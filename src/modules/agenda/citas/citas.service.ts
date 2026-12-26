import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cita, Prisma } from '../../../generated/prisma/client';
import { esUuidV4 } from '../../../common/uuid';
import type { UsuarioAutenticado } from '../../auth/auth.tipos';
import { CargosService } from '../../pagos/cargos.service';
import { AuditarAgenda } from '../auditar';
import { ComandosService, MetaComando, SalidaComando } from '../comando';
import { errorAgenda, idInvalido, versionDesactualizada } from '../errores';
import { evaluarAgendamiento, Evaluacion } from '../evaluar-agendamiento';
import { citaDto } from '../mapeo';
import { datosDe } from '../meta';
import { esGestor } from '../permisos';
import {
  exigirCita,
  exigirDoctor,
  exigirEntradaCatalogo,
  exigirPaciente,
  exigirSillon,
} from '../referencias';
import {
  correccionValida,
  EstadoCita,
  esEstadoActivo,
  exigirAccion,
  exigirTiempo,
} from '../transiciones';
import { exigirDentroDelHorizonte } from '../rangos';
import { notificarCitaAlPaciente } from '../../portal/citas/notificar-cita';
import {
  AceptarSinPagoDto,
  AtenderCitaDto,
  AvisoCitaDto,
  CancelarCitaDto,
  ConfirmarCitaDto,
  CorregirEstadoDto,
  CrearCitaDto,
  EditarCitaDto,
  NoAsistioCitaDto,
  RechazarSolicitudDto,
  ReprogramarCitaDto,
  RevalidarCitaDto,
} from './citas.dto';

type Tx = Prisma.TransactionClient;
const MS_HORA = 3_600_000;

@Injectable()
export class CitasService {
  constructor(
    private readonly comandos: ComandosService,
    private readonly auditar: AuditarAgenda,
    private readonly cargos: CargosService,
    private readonly config: ConfigService,
  ) {}

  private get maxConflictos() {
    return this.config.getOrThrow<number>('AGENDA_MAX_CONFLICTOS');
  }

  // ---------- helpers ----------

  private async cargarCita(
    tx: Tx,
    actor: UsuarioAutenticado,
    id: string,
    versionEsperada: number,
  ) {
    const c = await exigirCita(tx, actor.clinicaId, id);
    if (c.version !== versionEsperada)
      throw versionDesactualizada(citaDto(c, actor.rol));
    return c;
  }

  /** Pasado (§7.2 paso 4 y §9.3): devuelve el instante de referencia para `anticipacionHoras`. */
  private async validarPasado(
    tx: Tx,
    actor: UsuarioAutenticado,
    meta: MetaComando,
    inicio: Date,
    registroTardio: boolean,
  ): Promise<number> {
    const ahora = Date.now();
    if (registroTardio) {
      if (inicio.getTime() > ahora)
        throw errorAgenda(409, 'DEMASIADO_PRONTO', 'Todavía no es la hora');
      return ahora;
    }
    if (inicio.getTime() >= ahora) return ahora;
    const r = meta.realizadaEnTexto ? Date.parse(meta.realizadaEnTexto) : NaN;
    const enPasado = () =>
      errorAgenda(422, 'CITA_EN_PASADO', 'La hora ya pasó');
    if (!meta.esSync || Number.isNaN(r)) throw enPasado();
    const disp = await tx.dispositivoSync.findUnique({
      where: {
        clinicaId_usuarioId_dispositivoId: {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          dispositivoId: meta.dispositivoId,
        },
      },
    });
    const ok =
      disp !== null &&
      r <= inicio.getTime() &&
      r >= disp.ultimoContactoEn.getTime() &&
      r >= ahora - 50 * MS_HORA &&
      r >= (disp.ultimaRealizadaEn?.getTime() ?? 0);
    if (!ok) throw enPasado();
    await tx.dispositivoSync.update({
      where: { id: disp.id },
      data: { ultimaRealizadaEn: new Date(r) },
    });
    return r;
  }

  /** `realizadaEn` solo si es confiable (mismas cotas que §9.3); si no, la hora del servidor. */
  private async momentoConfiable(
    tx: Tx,
    actor: UsuarioAutenticado,
    meta: MetaComando,
  ): Promise<number> {
    const ahora = Date.now();
    const r = meta.realizadaEnTexto ? Date.parse(meta.realizadaEnTexto) : NaN;
    if (!meta.esSync || Number.isNaN(r)) return ahora;
    const disp = await tx.dispositivoSync.findUnique({
      where: {
        clinicaId_usuarioId_dispositivoId: {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          dispositivoId: meta.dispositivoId,
        },
      },
    });
    const ok =
      disp !== null &&
      r >= disp.ultimoContactoEn.getTime() &&
      r >= ahora - 50 * MS_HORA &&
      r <= ahora + 5 * 60_000 &&
      r >= (disp.ultimaRealizadaEn?.getTime() ?? 0);
    return ok ? r : ahora;
  }

  private parseInicio(texto: string): Date {
    const d = new Date(texto);
    if (Number.isNaN(d.getTime()) || d.getTime() % 60_000 !== 0) {
      throw errorAgenda(422, 'VALIDACION', 'Hora de inicio no válida');
    }
    exigirDentroDelHorizonte(d);
    return d;
  }

  private evaluar(
    tx: Tx,
    actor: UsuarioAutenticado,
    meta: MetaComando,
    p: {
      citaId?: string;
      pacienteId: string;
      doctorId: string;
      sillonId: string | null;
      inicio: Date;
      fin: Date;
      confirmarFueraDeHorario: boolean;
      sobrecupoMotivo?: string;
      permitirConflicto: boolean;
    },
  ): Promise<Evaluacion> {
    return evaluarAgendamiento(tx, {
      clinicaId: actor.clinicaId,
      actor,
      meta,
      maxConflictos: this.maxConflictos,
      ...p,
    });
  }

  private async resolvioConflicto(
    tx: Tx,
    actor: UsuarioAutenticado,
    m: MetaComando,
    cita: Cita,
    via: string,
  ) {
    if (!cita.conflicto) return;
    await this.auditar.registrar(
      tx,
      actor,
      m,
      'CITA_CONFLICTO_RESUELTO',
      'Cita',
      cita.id,
      {
        conflictoAnterior: cita.conflicto,
        via,
      },
    );
  }

  private async primeraAtencion(tx: Tx, clinicaId: string, pacienteId: string) {
    const primera = await tx.cita.findFirst({
      where: { clinicaId, pacienteId, estado: 'ATENDIDA', borradoEn: null },
      orderBy: { estadoCambiadoEn: 'asc' },
      select: { estadoCambiadoEn: true },
    });
    await tx.paciente.update({
      where: { id: pacienteId, clinicaId },
      data: {
        primeraAtencionEn: primera?.estadoCambiadoEn ?? null,
        version: { increment: 1 },
      },
    });
  }

  // ---------- comandos ----------

  crear(actor: UsuarioAutenticado, dto: CrearCitaDto, meta: MetaComando) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_CREAR',
        opId: dto.opId,
        entidadId: dto.id,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        if (!esUuidV4(dto.id)) throw idInvalido();
        if (
          await tx.cita.findUnique({
            where: { id: dto.id },
            select: { id: true },
          })
        )
          throw idInvalido();
        const paciente = await exigirPaciente(
          tx,
          actor.clinicaId,
          dto.pacienteId,
        );
        await exigirDoctor(tx, actor.clinicaId, dto.doctorId);
        if (dto.sillonId) await exigirSillon(tx, actor.clinicaId, dto.sillonId);
        if (dto.reprogramadaDesdeId)
          await exigirCita(tx, actor.clinicaId, dto.reprogramadaDesdeId);
        const duracion = dto.duracionMin ?? 30;
        const inicio = this.parseInicio(dto.inicio);
        const fin = new Date(inicio.getTime() + duracion * 60_000);
        const registroTardio = dto.registroTardio === true;
        const referencia = await this.validarPasado(
          tx,
          actor,
          meta,
          inicio,
          registroTardio,
        );
        const ev = await this.evaluar(tx, actor, meta, {
          pacienteId: dto.pacienteId,
          doctorId: dto.doctorId,
          sillonId: dto.sillonId ?? null,
          inicio,
          fin,
          confirmarFueraDeHorario: dto.confirmarFueraDeHorario === true,
          sobrecupoMotivo: dto.sobrecupo?.motivo,
          permitirConflicto: true,
        });
        const esNuevo = paciente.primeraAtencionEn === null;
        const ahora = new Date();
        await tx.cita.create({
          data: {
            id: dto.id,
            clinicaId: actor.clinicaId,
            pacienteId: dto.pacienteId,
            doctorId: dto.doctorId,
            sillonId: dto.sillonId ?? null,
            inicio,
            fin,
            duracionMin: duracion,
            motivo: dto.motivo ?? null,
            estado: registroTardio ? 'ATENDIDA' : 'AGENDADA',
            estadoCambiadoEn: ahora,
            estadoCambiadoPorId: actor.id,
            canal: actor.cliente === 'WEB' ? 'WEB' : 'MOVIL',
            creadoPorId: actor.id,
            esPrimeraCita: esNuevo,
            registroTardio,
            fueraDeHorario: ev.fueraDeHorario,
            sobrecupo: ev.sobrecupo,
            sobrecupoMotivo: ev.sobrecupoMotivo,
            conflicto: ev.conflicto,
            reprogramadaDesdeId: dto.reprogramadaDesdeId ?? null,
          },
        });
        void referencia;
        const ids: SalidaComando['ids'] = { citas: [dto.id], pacientes: [] };
        const avisos = [...ev.avisos];
        if (registroTardio) {
          if (esNuevo) {
            await tx.paciente.update({
              where: { id: paciente.id, clinicaId: actor.clinicaId },
              data: { primeraAtencionEn: ahora, version: { increment: 1 } },
            });
            ids.pacientes = [paciente.id];
          }
        } else if (esNuevo) {
          const a = await this.cargos.generarAnticipo(
            tx,
            { actor, meta: m },
            {
              opId: dto.opId,
              citaId: dto.id,
              pacienteId: paciente.id,
            },
          );
          ids.cargos = a.cargos;
          avisos.push(...a.avisos);
        }
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_CREADA',
          'Cita',
          dto.id,
          {
            pacienteId: dto.pacienteId,
            doctorId: dto.doctorId,
            sillonId: dto.sillonId ?? null,
            inicio: inicio.toISOString(),
            duracionMin: duracion,
          },
        );
        if (ev.sobrecupo)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_SOBRECUPO',
            'Cita',
            dto.id,
            {},
          );
        if (ev.fueraDeHorario)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_FUERA_DE_HORARIO',
            'Cita',
            dto.id,
            {},
          );
        if (registroTardio)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_REGISTRO_TARDIO',
            'Cita',
            dto.id,
            {},
          );
        if (ev.conflicto) {
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_CONFLICTO_REGISTRADO',
            'Cita',
            dto.id,
            {
              conflicto: ev.conflicto,
            },
          );
        }
        return {
          resultado: ev.conflicto ? 'CONFLICTO_HORARIO' : 'APLICADA',
          avisos,
          ids,
        };
      },
    );
  }

  editar(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_EDITAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'EDITAR');
        const pacienteId = dto.pacienteId ?? c.pacienteId;
        // Una cita apartada desde el portal tiene su reserva y comprobantes ligados al paciente.
        if (c.estado === 'SOLICITADA' && pacienteId !== c.pacienteId) {
          throw errorAgenda(
            409,
            'TRANSICION_INVALIDA',
            'No se puede cambiar el paciente de una cita solicitada',
          );
        }
        if (pacienteId !== c.pacienteId)
          await exigirPaciente(tx, actor.clinicaId, pacienteId);
        const doctorId = dto.doctorId ?? c.doctorId;
        if (doctorId !== c.doctorId)
          await exigirDoctor(tx, actor.clinicaId, doctorId);
        const sillonId = dto.sillonId === undefined ? c.sillonId : dto.sillonId;
        if (sillonId && sillonId !== c.sillonId)
          await exigirSillon(tx, actor.clinicaId, sillonId);
        const duracion = dto.duracionMin ?? c.duracionMin;
        const fin = new Date(c.inicio.getTime() + duracion * 60_000);
        const cambiaTiempo =
          doctorId !== c.doctorId ||
          sillonId !== c.sillonId ||
          duracion !== c.duracionMin;
        const mismoSlot = doctorId === c.doctorId && duracion === c.duracionMin;
        const campos: string[] = [];
        const data: Prisma.CitaUncheckedUpdateInput = {
          version: { increment: 1 },
        };
        if (pacienteId !== c.pacienteId) {
          data.pacienteId = pacienteId;
          campos.push('pacienteId');
        }
        if (doctorId !== c.doctorId) {
          data.doctorId = doctorId;
          campos.push('doctorId');
        }
        if (sillonId !== c.sillonId) {
          data.sillonId = sillonId;
          campos.push('sillonId');
        }
        if (duracion !== c.duracionMin) {
          data.duracionMin = duracion;
          data.fin = fin;
          campos.push('duracionMin');
        }
        if (dto.motivo !== undefined && dto.motivo !== c.motivo) {
          data.motivo = dto.motivo;
          campos.push('motivo');
        }
        let ev: Evaluacion | null = null;
        if (cambiaTiempo) {
          ev = await this.evaluar(tx, actor, meta, {
            citaId: id,
            pacienteId,
            doctorId,
            sillonId,
            inicio: c.inicio,
            fin,
            confirmarFueraDeHorario:
              dto.confirmarFueraDeHorario === true ||
              (c.fueraDeHorario && mismoSlot),
            sobrecupoMotivo:
              dto.sobrecupo?.motivo ??
              (c.sobrecupo && mismoSlot
                ? (c.sobrecupoMotivo ?? undefined)
                : undefined),
            permitirConflicto: false,
          });
          data.fueraDeHorario = ev.fueraDeHorario;
          data.sobrecupo = ev.sobrecupo;
          data.sobrecupoMotivo = ev.sobrecupoMotivo;
          data.conflicto = null;
        }
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data,
        });
        if (ev) await this.resolvioConflicto(tx, actor, m, c, 'EDICION');
        await this.auditar.registrar(tx, actor, m, 'CITA_EDITADA', 'Cita', id, {
          camposCambiados: campos,
        });
        if (ev?.sobrecupo && !c.sobrecupo)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_SOBRECUPO',
            'Cita',
            id,
            {},
          );
        if (ev?.fueraDeHorario && !c.fueraDeHorario)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_FUERA_DE_HORARIO',
            'Cita',
            id,
            {},
          );
        return {
          resultado: 'APLICADA',
          avisos: ev?.avisos ?? [],
          ids: { citas: [id] },
        };
      },
    );
  }

  reprogramar(
    actor: UsuarioAutenticado,
    id: string,
    dto: ReprogramarCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_REPROGRAMAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'REPROGRAMAR');
        const doctorId = dto.doctorId ?? c.doctorId;
        if (doctorId !== c.doctorId)
          await exigirDoctor(tx, actor.clinicaId, doctorId);
        const sillonId = dto.sillonId === undefined ? c.sillonId : dto.sillonId;
        if (sillonId && sillonId !== c.sillonId)
          await exigirSillon(tx, actor.clinicaId, sillonId);
        const duracion = dto.duracionMin ?? c.duracionMin;
        const inicio = this.parseInicio(dto.inicio);
        const fin = new Date(inicio.getTime() + duracion * 60_000);
        await this.validarPasado(tx, actor, meta, inicio, false);
        const ev = await this.evaluar(tx, actor, meta, {
          citaId: id,
          pacienteId: c.pacienteId,
          doctorId,
          sillonId,
          inicio,
          fin,
          confirmarFueraDeHorario: dto.confirmarFueraDeHorario === true,
          sobrecupoMotivo: dto.sobrecupo?.motivo,
          permitirConflicto: false,
        });
        const ahora = new Date();
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            inicio,
            fin,
            duracionMin: duracion,
            doctorId,
            sillonId,
            estado: 'AGENDADA',
            ...(c.estado !== 'AGENDADA'
              ? { estadoCambiadoEn: ahora, estadoCambiadoPorId: actor.id }
              : {}),
            confirmacionRespuesta: 'SIN_RESPUESTA',
            confirmacionMedio: null,
            confirmacionEn: null,
            confirmacionPorId: null,
            confirmacionJustificacion: null,
            reprogramaciones: { increment: 1 },
            avisoEstado: 'PENDIENTE',
            avisoMotivo: 'REPROGRAMACION',
            avisoMedio: null,
            avisoEn: null,
            avisoPorId: null,
            avisoSinConsentimientoWhatsapp: false,
            fueraDeHorario: ev.fueraDeHorario,
            sobrecupo: ev.sobrecupo,
            sobrecupoMotivo: ev.sobrecupoMotivo,
            conflicto: null,
            version: { increment: 1 },
          },
        });
        await this.resolvioConflicto(tx, actor, m, c, 'EDICION');
        const cuenta = dto.cuentaComoCancelacion === true;
        const ids: SalidaComando['ids'] = { citas: [id] };
        if (cuenta) {
          ids.cargos = await this.cargos.cobroPorPerdida(
            tx,
            { actor, meta: m },
            {
              opId: dto.opId,
              citaId: id,
              pacienteId: c.pacienteId,
              causa: 'REPROGRAMACION_COMO_CANCELACION',
            },
          );
        }
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_REPROGRAMADA',
          'Cita',
          id,
          {
            inicioAnterior: c.inicio.toISOString(),
            inicioNuevo: inicio.toISOString(),
            reprogramaciones: c.reprogramaciones + 1,
            cuentaComoCancelacion: cuenta,
          },
        );
        if (ev.sobrecupo)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_SOBRECUPO',
            'Cita',
            id,
            {},
          );
        if (ev.fueraDeHorario)
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_FUERA_DE_HORARIO',
            'Cita',
            id,
            {},
          );
        return { resultado: 'APLICADA', avisos: ev.avisos, ids };
      },
    );
  }

  confirmar(
    actor: UsuarioAutenticado,
    id: string,
    dto: ConfirmarCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_CONFIRMAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'CONFIRMAR');
        const ahora = new Date();
        const asistira = dto.respuesta === 'ASISTIRA';
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            confirmacionRespuesta: dto.respuesta,
            confirmacionMedio: dto.medio,
            confirmacionEn: ahora,
            confirmacionPorId: actor.id,
            confirmacionJustificacion: dto.justificacion ?? null,
            ...(asistira
              ? {
                  estado: 'CONFIRMADA',
                  estadoCambiadoEn: ahora,
                  estadoCambiadoPorId: actor.id,
                }
              : {}),
            version: { increment: 1 },
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          asistira ? 'CITA_CONFIRMADA' : 'CITA_CONFIRMACION_REGISTRADA',
          'Cita',
          id,
          {
            respuesta: dto.respuesta,
            medio: dto.medio,
          },
        );
        return { resultado: 'APLICADA', avisos: [], ids: { citas: [id] } };
      },
    );
  }

  atender(
    actor: UsuarioAutenticado,
    id: string,
    dto: AtenderCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_ATENDER',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'ATENDER');
        exigirTiempo('ATENDER', c.inicio.getTime(), Date.now());
        const ahora = new Date();
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            estado: 'ATENDIDA',
            conflicto: null,
            estadoCambiadoEn: ahora,
            estadoCambiadoPorId: actor.id,
            version: { increment: 1 },
          },
        });
        await this.resolvioConflicto(tx, actor, m, c, 'ATENDIDA');
        const ids: SalidaComando['ids'] = { citas: [id] };
        const paciente = await exigirPaciente(
          tx,
          actor.clinicaId,
          c.pacienteId,
        );
        if (paciente.primeraAtencionEn === null) {
          await tx.paciente.update({
            where: { id: paciente.id, clinicaId: actor.clinicaId },
            data: { primeraAtencionEn: ahora, version: { increment: 1 } },
          });
          ids.pacientes = [paciente.id];
        }
        // Los pagos del anticipo o de la reserva pasan a contar como abono (RN-PT-06).
        ids.cargos = await this.cargos.aplicarComoAbono(
          tx,
          { actor, meta: m },
          id,
        );
        const pendiente = await tx.cargo.findFirst({
          where: {
            clinicaId: actor.clinicaId,
            citaId: id,
            tipo: { in: ['ANTICIPO', 'RESERVA'] },
            estado: 'PENDIENTE',
            borradoEn: null,
          },
          select: { id: true },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_ATENDIDA',
          'Cita',
          id,
          {},
        );
        return {
          resultado: 'APLICADA',
          // También con una RESERVA pendiente: el código no se renombra porque el móvil ya lo usa.
          avisos: pendiente ? ['ANTICIPO_PENDIENTE'] : [],
          ids,
        };
      },
    );
  }

  noAsistio(
    actor: UsuarioAutenticado,
    id: string,
    dto: NoAsistioCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_NO_ASISTIO',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'NO_ASISTIO');
        exigirTiempo('NO_ASISTIO', c.inicio.getTime(), Date.now());
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            estado: 'NO_ASISTIO',
            conflicto: null,
            estadoCambiadoEn: new Date(),
            estadoCambiadoPorId: actor.id,
            noAsistioJustificacion: dto.justificacion ?? null,
            version: { increment: 1 },
          },
        });
        await this.resolvioConflicto(tx, actor, m, c, 'NO_ASISTIO');
        const cargos = await this.cargos.cobroPorPerdida(
          tx,
          { actor, meta: m },
          {
            opId: dto.opId,
            citaId: id,
            pacienteId: c.pacienteId,
            causa: 'NO_ASISTIO',
          },
        );
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_NO_ASISTIO',
          'Cita',
          id,
          {},
        );
        return {
          resultado: 'APLICADA',
          avisos: [],
          ids: { citas: [id], cargos },
        };
      },
    );
  }

  cancelar(
    actor: UsuarioAutenticado,
    id: string,
    dto: CancelarCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_CANCELAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'CANCELAR');
        const motivo = await exigirEntradaCatalogo(
          tx,
          actor.clinicaId,
          dto.motivoCancelacionId,
          'MOTIVO_CANCELACION',
        );
        if (motivo.pideTexto && !dto.motivoTexto) {
          throw errorAgenda(
            422,
            'TEXTO_REQUERIDO',
            'Falta el texto del motivo',
          );
        }
        const ref = await this.momentoConfiable(tx, actor, meta);
        const ahora = new Date();
        const anticipacionHoras = Math.floor(
          (c.inicio.getTime() - ref) / MS_HORA,
        );
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            estado: 'CANCELADA',
            conflicto: null,
            estadoCambiadoEn: ahora,
            estadoCambiadoPorId: actor.id,
            canceladaPor: dto.canceladaPor,
            motivoCancelacionId: motivo.id,
            motivoCancelacionTexto: dto.motivoTexto ?? null,
            anticipacionHoras,
            canceladaEn: ahora,
            avisoEstado: 'PENDIENTE',
            avisoMotivo: 'CANCELACION',
            avisoMedio: null,
            avisoEn: null,
            avisoPorId: null,
            avisoSinConsentimientoWhatsapp: false,
            version: { increment: 1 },
          },
        });
        await this.resolvioConflicto(tx, actor, m, c, 'CANCELADA');
        const ids: SalidaComando['ids'] = { citas: [id], cargos: [] };
        ids.cargos = await this.cargos.cobroPorPerdida(
          tx,
          { actor, meta: m },
          {
            opId: dto.opId,
            citaId: id,
            pacienteId: c.pacienteId,
            causa: dto.canceladaPor === 'PACIENTE' ? 'PACIENTE' : 'CLINICA',
            sinCobroMotivo: dto.sinCobro?.motivo,
          },
        );
        if (c.canal === 'PORTAL') {
          await notificarCitaAlPaciente(tx, {
            clinicaId: actor.clinicaId,
            pacienteId: c.pacienteId,
            citaId: id,
            tipo: 'CITA_CANCELADA',
            version: c.version + 1,
          });
        }
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_CANCELADA',
          'Cita',
          id,
          {
            canceladaPor: dto.canceladaPor,
            catalogoClave: motivo.codigo,
            anticipacionHoras,
            sinCobro: dto.sinCobro !== undefined,
          },
        );
        return { resultado: 'APLICADA', avisos: [], ids };
      },
    );
  }

  /**
   * Cita apartada desde el portal → CONFIRMADA sin pago (PP-29). El cargo de la reserva queda PENDIENTE
   * (solo DOCTOR o ENCARGADA pueden exonerarlo). Con un comprobante PENDIENTE → 409 `COMPROBANTE_PENDIENTE`.
   * REST solamente: no viaja por el push.
   */
  aceptarSinPago(
    actor: UsuarioAutenticado,
    id: string,
    dto: AceptarSinPagoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_ACEPTAR_SIN_PAGO',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'ACEPTAR');
        // Con un comprobante en revisión, el personal lo valida o lo rechaza antes (no se pierde el pago).
        const enRevision = await tx.comprobantePortal.findFirst({
          where: {
            clinicaId: actor.clinicaId,
            citaId: id,
            estado: 'PENDIENTE',
            borradoEn: null,
          },
          select: { id: true },
        });
        if (enRevision) {
          throw errorAgenda(
            409,
            'COMPROBANTE_PENDIENTE',
            'La cita tiene un comprobante en revisión: valídalo o recházalo primero',
          );
        }
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            estado: 'CONFIRMADA',
            estadoCambiadoEn: new Date(),
            estadoCambiadoPorId: actor.id,
            version: { increment: 1 },
          },
        });
        await notificarCitaAlPaciente(tx, {
          clinicaId: actor.clinicaId,
          pacienteId: c.pacienteId,
          citaId: id,
          tipo: 'CITA_CONFIRMADA',
          version: c.version + 1,
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_ACEPTADA_SIN_PAGO',
          'Cita',
          id,
          {},
        );
        return { resultado: 'APLICADA', avisos: [], ids: { citas: [id] } };
      },
    );
  }

  /**
   * Cita apartada desde el portal → CANCELADA por la clínica, sin cobro (PP-29). La RESERVA sin pagos se
   * anula y con pagos vigentes queda como saldo a favor; el ANTICIPO no cambia (`cobros-cancelacion.ts`).
   * Un comprobante en revisión se rechaza (OTRO).
   * REST solamente: no viaja por el push.
   */
  rechazarSolicitud(
    actor: UsuarioAutenticado,
    id: string,
    dto: RechazarSolicitudDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_RECHAZAR_SOLICITUD',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'RECHAZAR_SOLICITUD');
        const motivo = await exigirEntradaCatalogo(
          tx,
          actor.clinicaId,
          dto.motivoCancelacionId,
          'MOTIVO_CANCELACION',
        );
        if (motivo.pideTexto && !dto.motivoTexto) {
          throw errorAgenda(
            422,
            'TEXTO_REQUERIDO',
            'Falta el texto del motivo',
          );
        }
        const ahora = new Date();
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            estado: 'CANCELADA',
            estadoCambiadoEn: ahora,
            estadoCambiadoPorId: actor.id,
            canceladaPor: 'CLINICA',
            motivoCancelacionId: motivo.id,
            motivoCancelacionTexto: dto.motivoTexto ?? null,
            anticipacionHoras: Math.floor(
              (c.inicio.getTime() - ahora.getTime()) / MS_HORA,
            ),
            canceladaEn: ahora,
            avisoEstado: 'PENDIENTE',
            avisoMotivo: 'CANCELACION',
            version: { increment: 1 },
          },
        });
        const pendientes = await tx.comprobantePortal.updateMany({
          where: {
            clinicaId: actor.clinicaId,
            citaId: id,
            estado: 'PENDIENTE',
            borradoEn: null,
          },
          data: {
            estado: 'RECHAZADO',
            rechazoMotivo: 'OTRO',
            revisadoPorId: actor.id,
            revisadoEn: ahora,
            version: { increment: 1 },
          },
        });
        const cargos = await this.cargos.cobroPorPerdida(
          tx,
          { actor, meta: m },
          {
            opId: dto.opId,
            citaId: id,
            pacienteId: c.pacienteId,
            causa: 'CLINICA',
          },
        );
        await notificarCitaAlPaciente(tx, {
          clinicaId: actor.clinicaId,
          pacienteId: c.pacienteId,
          citaId: id,
          tipo: 'CITA_CANCELADA',
          version: c.version + 1,
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_SOLICITUD_RECHAZADA',
          'Cita',
          id,
          {
            catalogoClave: motivo.codigo,
            comprobantesRechazados: pendientes.count,
          },
        );
        return {
          resultado: 'APLICADA',
          avisos: [],
          ids: { citas: [id], cargos },
        };
      },
    );
  }

  corregirEstado(
    actor: UsuarioAutenticado,
    id: string,
    dto: CorregirEstadoDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_CORREGIR_ESTADO',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        const desde = c.estado;
        const hacia = dto.estadoNuevo as EstadoCita;
        if (!correccionValida(desde, hacia)) {
          throw errorAgenda(
            409,
            'TRANSICION_INVALIDA',
            'La cita no admite esta corrección',
          );
        }
        if (hacia === 'CANCELADA' && !dto.canceladaPor) {
          throw errorAgenda(422, 'VALIDACION', 'Falta quién canceló');
        }
        const motivoCat = dto.motivoCancelacionId
          ? await exigirEntradaCatalogo(
              tx,
              actor.clinicaId,
              dto.motivoCancelacionId,
              'MOTIVO_CANCELACION',
            )
          : null;
        const cx = { actor, meta: m };
        const ahora = new Date();
        const data: Prisma.CitaUncheckedUpdateInput = {
          estado: hacia,
          estadoCambiadoEn: ahora,
          estadoCambiadoPorId: actor.id,
          correccionMotivo: dto.motivo,
          version: { increment: 1 },
        };
        const ids: SalidaComando['ids'] = {
          citas: [id],
          cargos: [],
          pacientes: [],
        };
        const avisos: string[] = [];
        let eraConflicto = false;
        if (desde === 'ATENDIDA' || desde === 'CANCELADA') {
          ids.cargos!.push(
            ...(await this.cargos.limpiarAbonoAplicado(tx, cx, id)),
          );
        }
        if (desde === 'NO_ASISTIO' || desde === 'CANCELADA') {
          const r = await this.cargos.anularCancelacionPendiente(
            tx,
            cx,
            id,
            dto.motivo,
          );
          ids.cargos!.push(...r.cargos);
          avisos.push(...r.avisos);
        }
        if (desde === 'CANCELADA') {
          Object.assign(data, {
            canceladaPor: null,
            motivoCancelacionId: null,
            motivoCancelacionTexto: null,
            anticipacionHoras: null,
            canceladaEn: null,
          });
        }
        if (desde === 'NO_ASISTIO') data.noAsistioJustificacion = null;
        if (esEstadoActivo(hacia)) {
          const ev = await this.evaluar(tx, actor, meta, {
            citaId: id,
            pacienteId: c.pacienteId,
            doctorId: c.doctorId,
            sillonId: c.sillonId,
            inicio: c.inicio,
            fin: c.fin,
            confirmarFueraDeHorario: true,
            sobrecupoMotivo: c.sobrecupo
              ? (c.sobrecupoMotivo ?? undefined)
              : undefined,
            permitirConflicto: false,
          });
          Object.assign(data, {
            fueraDeHorario: ev.fueraDeHorario,
            sobrecupo: ev.sobrecupo,
            sobrecupoMotivo: ev.sobrecupoMotivo,
            conflicto: null,
          });
          eraConflicto = c.conflicto !== null;
          avisos.push(...ev.avisos);
        }
        // Se restaura siempre al salir de una cita perdida: si la nueva causa también la pierde, el
        // cobro se decide de nuevo con la regla única y no se duplica la reserva retenida.
        if (
          esEstadoActivo(hacia) ||
          hacia === 'ATENDIDA' ||
          desde === 'NO_ASISTIO' ||
          desde === 'CANCELADA'
        ) {
          ids.cargos!.push(
            ...(await this.cargos.restaurarAnticipoRetenido(tx, cx, id)),
          );
        }
        if (hacia === 'ATENDIDA') {
          ids.cargos!.push(...(await this.cargos.aplicarComoAbono(tx, cx, id)));
        }
        if (hacia === 'CANCELADA') {
          Object.assign(data, {
            canceladaPor: dto.canceladaPor,
            motivoCancelacionId: motivoCat?.id ?? null,
            canceladaEn: ahora,
            avisoEstado: 'PENDIENTE',
            avisoMotivo: 'CANCELACION',
          });
          ids.cargos!.push(
            ...(await this.cargos.cobroPorPerdida(tx, cx, {
              opId: dto.opId,
              citaId: id,
              pacienteId: c.pacienteId,
              causa: dto.canceladaPor === 'PACIENTE' ? 'PACIENTE' : 'CLINICA',
            })),
          );
        }
        if (hacia === 'NO_ASISTIO') {
          ids.cargos!.push(
            ...(await this.cargos.cobroPorPerdida(tx, cx, {
              opId: dto.opId,
              citaId: id,
              pacienteId: c.pacienteId,
              causa: 'NO_ASISTIO',
            })),
          );
        }
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data,
        });
        if (eraConflicto)
          await this.resolvioConflicto(tx, actor, m, c, 'EDICION');
        if (hacia === 'ATENDIDA' || desde === 'ATENDIDA') {
          await this.primeraAtencion(tx, actor.clinicaId, c.pacienteId);
          ids.pacientes!.push(c.pacienteId);
        }
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_ESTADO_CORREGIDO',
          'Cita',
          id,
          {
            estadoAnterior: desde,
            estadoNuevo: hacia,
          },
        );
        return { resultado: 'APLICADA', avisos, ids };
      },
    );
  }

  avisar(
    actor: UsuarioAutenticado,
    id: string,
    dto: AvisoCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_AVISO',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        if (c.avisoEstado !== 'PENDIENTE') {
          throw errorAgenda(
            409,
            'TRANSICION_INVALIDA',
            'La cita no tiene un aviso pendiente',
          );
        }
        const p = await exigirPaciente(tx, actor.clinicaId, c.pacienteId);
        const sinConsentimiento =
          dto.medio === 'WHATSAPP' && p.aceptaWhatsapp !== true;
        if (sinConsentimiento && dto.sinConsentimientoWhatsapp !== true) {
          throw errorAgenda(
            422,
            'CONSENTIMIENTO_WHATSAPP_REQUERIDO',
            'El paciente no aceptó WhatsApp',
          );
        }
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            avisoEstado: 'NOTIFICADO',
            avisoMedio: dto.medio,
            avisoEn: new Date(),
            avisoPorId: actor.id,
            avisoSinConsentimientoWhatsapp: sinConsentimiento,
            version: { increment: 1 },
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'CITA_AVISO_REGISTRADO',
          'Cita',
          id,
          {
            medio: dto.medio,
            sinConsentimientoWhatsapp: sinConsentimiento,
          },
        );
        return { resultado: 'APLICADA', avisos: [], ids: { citas: [id] } };
      },
    );
  }

  revalidar(
    actor: UsuarioAutenticado,
    id: string,
    dto: RevalidarCitaDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'CITA_REVALIDAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx): Promise<SalidaComando> => {
        const c = await this.cargarCita(tx, actor, id, dto.versionEsperada);
        exigirAccion(c.estado, 'EDITAR');
        if (!c.conflicto)
          throw errorAgenda(
            409,
            'TRANSICION_INVALIDA',
            'La cita no está en conflicto',
          );
        const ev = await this.evaluar(tx, actor, meta, {
          citaId: id,
          pacienteId: c.pacienteId,
          doctorId: c.doctorId,
          sillonId: c.sillonId,
          inicio: c.inicio,
          fin: c.fin,
          confirmarFueraDeHorario:
            dto.confirmarFueraDeHorario === true || c.fueraDeHorario,
          sobrecupoMotivo:
            dto.sobrecupo?.motivo ??
            (c.sobrecupo ? (c.sobrecupoMotivo ?? undefined) : undefined),
          permitirConflicto: false,
        });
        await tx.cita.update({
          where: { id, clinicaId: actor.clinicaId },
          data: {
            conflicto: null,
            fueraDeHorario: ev.fueraDeHorario,
            sobrecupo: ev.sobrecupo,
            sobrecupoMotivo: ev.sobrecupoMotivo,
            version: { increment: 1 },
          },
        });
        const via =
          !c.sobrecupo && ev.sobrecupo
            ? 'SOBRECUPO'
            : !c.fueraDeHorario && ev.fueraDeHorario
              ? 'FUERA_DE_HORARIO_APROBADO'
              : 'SIN_CHOQUE';
        await this.resolvioConflicto(tx, actor, m, c, via);
        if (via === 'SOBRECUPO')
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_SOBRECUPO',
            'Cita',
            id,
            {},
          );
        if (via === 'FUERA_DE_HORARIO_APROBADO')
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'CITA_FUERA_DE_HORARIO',
            'Cita',
            id,
            {},
          );
        return {
          resultado: 'APLICADA',
          avisos: ev.avisos,
          ids: { citas: [id] },
        };
      },
    );
  }
}

void esGestor;
