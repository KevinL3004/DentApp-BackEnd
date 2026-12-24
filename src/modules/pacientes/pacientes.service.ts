import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import {
  bloquearClinica,
  nombreRestriccion,
} from '../../common/bloquear-clinica';
import {
  aadPaciente,
  aadTutor,
  cifrarDato,
  descifrarDato,
  dpiParcial,
  hmacDpi,
  normalizarDpi,
} from '../../common/cripto-datos';
import { centavosATexto } from '../../common/dinero';
import { fechaLocal } from '../../common/zona';
import { escaparLike, normalizar } from '../../common/texto';
import { esUuidV4 } from '../../common/uuid';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { AuditarAgenda } from '../agenda/auditar';
import { ComandosService, MetaComando } from '../agenda/comando';
import {
  accionNoPermitida,
  errorAgenda,
  idInvalido,
  noEncontrado,
  versionDesactualizada,
} from '../agenda/errores';
import { cargoDto, citaDto, pacienteDto } from '../agenda/mapeo';
import { datosDe } from '../agenda/meta';
import { esGestor, exigirOperacion } from '../agenda/permisos';
import { exigirEntradaCatalogo, exigirPaciente } from '../agenda/referencias';
import { saldoPaciente, totalRetenido } from '../pagos/saldo';
import { ArchivosService } from '../archivos/archivos.service';
import type { MetaAuditoria } from '../archivos/archivos.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import {
  CrearPacienteDto,
  EditarPacienteDto,
  EditarTutoresDto,
} from './pacientes.dto';
import { calcularEdad, esMenorDeEdad } from './edad';
import { municipioValido } from './municipios';

const REGEX_TELEFONO = /^\+502\d{8}$/;
export const telefonoParcial = (t: string) => `+502 ****-${t.slice(-4)}`;
const calcularBusqueda = (n: string, a: string, t: string) =>
  `${normalizar(`${n} ${a}`)} ${t.slice(4)}`;

@Injectable()
export class PacientesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly comandos: ComandosService,
    private readonly auditar: AuditarAgenda,
    private readonly auditoria: AuditoriaService,
    private readonly archivos: ArchivosService,
    private readonly config: ConfigService,
  ) {}

  private readonly log = new Logger(PacientesService.name);

  crear(actor: UsuarioAutenticado, dto: CrearPacienteDto, meta: MetaComando) {
    const m = { ...meta, opId: dto.opId };
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'PACIENTE_CREAR',
        opId: dto.opId,
        entidadId: dto.id,
        datos: datosDe(dto),
      },
      async (tx) => {
        if (!esUuidV4(dto.id)) throw idInvalido();
        if (!REGEX_TELEFONO.test(dto.telefono)) {
          throw errorAgenda(422, 'TELEFONO_INVALIDO', 'Teléfono no válido');
        }
        if (
          await tx.paciente.findUnique({
            where: { id: dto.id },
            select: { id: true },
          })
        ) {
          throw idInvalido();
        }
        const origen = await exigirEntradaCatalogo(
          tx,
          actor.clinicaId,
          dto.origenId,
          'ORIGEN_PACIENTE',
        );
        if (origen.pideTexto && !dto.origenTexto) {
          throw errorAgenda(
            422,
            'TEXTO_REQUERIDO',
            'Falta el texto de la opción elegida',
          );
        }
        const avisos: string[] = [];
        const candidatos = await tx.paciente.findMany({
          where: {
            clinicaId: actor.clinicaId,
            borradoEn: null,
            OR: [
              { telefono: dto.telefono },
              {
                busqueda: {
                  startsWith: `${normalizar(`${dto.nombres} ${dto.apellidos}`)} `,
                },
              },
            ],
          },
          take: 5,
        });
        if (candidatos.length > 0) {
          // Sin red el paciente no se pierde: se guarda y se avisa (S9).
          if (dto.confirmarNoDuplicado || meta.sinRed)
            avisos.push('POSIBLE_DUPLICADO');
          else {
            throw errorAgenda(
              409,
              'POSIBLE_DUPLICADO',
              'Posible paciente repetido',
              {
                candidatos: candidatos.map((c) => ({
                  id: c.id,
                  nombres: c.nombres,
                  apellidos: c.apellidos,
                  telefonoParcial: telefonoParcial(c.telefono),
                })),
              },
            );
          }
        }
        const ahora = new Date();
        await tx.paciente.create({
          data: {
            id: dto.id,
            clinicaId: actor.clinicaId,
            nombres: dto.nombres,
            apellidos: dto.apellidos,
            telefono: dto.telefono,
            busqueda: calcularBusqueda(
              dto.nombres,
              dto.apellidos,
              dto.telefono,
            ),
            fechaNacimiento: dto.fechaNacimiento
              ? new Date(`${dto.fechaNacimiento}T00:00:00Z`)
              : null,
            origenId: dto.origenId,
            origenTexto: dto.origenTexto ?? null,
            campanaOrigen: dto.campanaOrigen ?? null,
            aceptaWhatsapp: dto.aceptaWhatsapp ?? null,
            aceptaWhatsappPorId:
              dto.aceptaWhatsapp === undefined ? null : actor.id,
            aceptaWhatsappEn: dto.aceptaWhatsapp === undefined ? null : ahora,
            nota: dto.nota ?? null,
            creadoPorId: actor.id,
          },
        });
        await this.auditar.registrar(
          tx,
          actor,
          m,
          'PACIENTE_CREADO',
          'Paciente',
          dto.id,
          {
            origenId: dto.origenId,
          },
        );
        return {
          resultado: 'APLICADA' as const,
          avisos,
          ids: { pacientes: [dto.id] },
        };
      },
    );
  }

  editar(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarPacienteDto,
    meta: MetaComando,
  ) {
    const m = { ...meta, opId: dto.opId };
    // El DPI en claro nunca entra al hash de la operación (13 dígitos se romperían por fuerza bruta).
    let dpiNuevo: string | null | undefined;
    if (dto.dpi === null) dpiNuevo = null;
    else if (dto.dpi !== undefined) {
      dpiNuevo = normalizarDpi(dto.dpi);
      if (!dpiNuevo) {
        throw errorAgenda(422, 'DPI_INVALIDO', 'El DPI debe tener 13 dígitos');
      }
    }
    const dpiHmacNuevo = dpiNuevo ? this.hmac(dpiNuevo) : dpiNuevo;
    if (
      dto.municipioCodigo !== undefined &&
      dto.municipioCodigo !== null &&
      !municipioValido(dto.municipioCodigo)
    ) {
      throw errorAgenda(422, 'MUNICIPIO_INVALIDO', 'Municipio no válido');
    }
    return this.comandos
      .ejecutar(
        {
          actor,
          meta,
          tipo: 'PACIENTE_EDITAR',
          opId: dto.opId,
          entidadId: id,
          versionEsperada: dto.versionEsperada,
          datos: { ...datosDe(dto), dpi: dpiHmacNuevo },
        },
        async (tx) => {
          const p = await exigirPaciente(tx, actor.clinicaId, id);
          if (p.version !== dto.versionEsperada)
            throw versionDesactualizada(pacienteDto(p));
          if (
            dto.telefono !== undefined &&
            !REGEX_TELEFONO.test(dto.telefono)
          ) {
            throw errorAgenda(422, 'TELEFONO_INVALIDO', 'Teléfono no válido');
          }
          if (dto.origenId !== undefined) {
            const o = await exigirEntradaCatalogo(
              tx,
              actor.clinicaId,
              dto.origenId,
              'ORIGEN_PACIENTE',
            );
            if (o.pideTexto && !(dto.origenTexto ?? p.origenTexto)) {
              throw errorAgenda(
                422,
                'TEXTO_REQUERIDO',
                'Falta el texto de la opción elegida',
              );
            }
          }
          const data: Prisma.PacienteUncheckedUpdateInput = {};
          const cambiados: string[] = [];
          if (dpiNuevo !== undefined) {
            // La ASISTENTE solo registra un DPI que no existía; cambiarlo o borrarlo es de DOCTOR/ENCARGADA.
            // Siempre 403, aunque coincida: 200 vs 403 sería un oráculo del DPI.
            if (p.dpiHmac && !esGestor(actor.rol)) {
              throw accionNoPermitida();
            }
            if (dpiHmacNuevo) {
              const otro = await tx.paciente.findFirst({
                where: {
                  clinicaId: actor.clinicaId,
                  dpiHmac: dpiHmacNuevo,
                  borradoEn: null,
                  NOT: { id },
                },
                select: { id: true, nombres: true, apellidos: true },
              });
              if (otro) {
                // Sin el paciente para un no gestor: no puede averiguar el dueño de un DPI.
                throw errorAgenda(
                  409,
                  'DPI_DUPLICADO',
                  'El DPI ya existe',
                  esGestor(actor.rol) ? { paciente: otro } : undefined,
                );
              }
            }
            data.dpiHmac = dpiHmacNuevo ?? null;
            data.dpiCifrado = dpiNuevo
              ? cifrarDato(this.claveDatos(), aadPaciente(id), dpiNuevo)
              : null;
            data.dpiFinal = dpiNuevo ? dpiNuevo.slice(-4) : null;
            cambiados.push('dpi');
          }
          if (dto.fechaNacimiento) {
            const clinica = await tx.clinica.findUniqueOrThrow({
              where: { id: actor.clinicaId },
              select: { zonaHoraria: true },
            });
            const hoy = fechaLocal(Date.now(), clinica.zonaHoraria);
            if (esMenorDeEdad(dto.fechaNacimiento, hoy)) {
              const tutores = await tx.tutorPaciente.count({
                where: {
                  clinicaId: actor.clinicaId,
                  pacienteId: id,
                  borradoEn: null,
                },
              });
              if (tutores === 0) {
                throw errorAgenda(
                  422,
                  'TUTOR_REQUERIDO',
                  'Un menor de edad requiere al menos un tutor',
                );
              }
            }
          }
          const poner = <K extends keyof EditarPacienteDto>(
            k: K,
            valor: unknown,
          ) => {
            if (dto[k] !== undefined) {
              (data as Record<string, unknown>)[k] = valor;
              cambiados.push(k);
            }
          };
          poner('nombres', dto.nombres);
          poner('apellidos', dto.apellidos);
          poner('telefono', dto.telefono);
          poner('origenId', dto.origenId);
          poner('origenTexto', dto.origenTexto);
          poner('campanaOrigen', dto.campanaOrigen);
          poner('nota', dto.nota);
          poner('correo', dto.correo);
          poner('ocupacion', dto.ocupacion);
          poner('estadoCivil', dto.estadoCivil);
          poner('municipioCodigo', dto.municipioCodigo);
          poner(
            'fechaNacimiento',
            dto.fechaNacimiento
              ? new Date(`${dto.fechaNacimiento}T00:00:00Z`)
              : undefined,
          );
          if (
            dto.aceptaWhatsapp !== undefined &&
            dto.aceptaWhatsapp !== p.aceptaWhatsapp
          ) {
            data.aceptaWhatsapp = dto.aceptaWhatsapp;
            data.aceptaWhatsappPorId = actor.id;
            data.aceptaWhatsappEn = new Date();
            cambiados.push('aceptaWhatsapp');
          }
          data.busqueda = calcularBusqueda(
            dto.nombres ?? p.nombres,
            dto.apellidos ?? p.apellidos,
            dto.telefono ?? p.telefono,
          );
          data.version = { increment: 1 };
          await tx.paciente.update({
            where: { id, clinicaId: actor.clinicaId },
            data,
          });
          await this.auditar.registrar(
            tx,
            actor,
            m,
            'PACIENTE_EDITADO',
            'Paciente',
            id,
            {
              camposCambiados: cambiados,
            },
          );
          return {
            resultado: 'APLICADA' as const,
            avisos: [],
            ids: { pacientes: [id] },
          };
        },
      )
      .catch((e: unknown) => {
        // Carrera entre dos altas del mismo DPI: el índice único parcial manda.
        if (nombreRestriccion(e).includes('paciente_dpi_unico')) {
          throw errorAgenda(409, 'DPI_DUPLICADO', 'El DPI ya existe');
        }
        throw e;
      });
  }

  async buscar(actor: UsuarioAutenticado, q: string, limite = 20) {
    exigirOperacion(actor.rol, 'PACIENTE_CREAR');
    const patron = `%${escaparLike(normalizar(q))}%`;
    const filas = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM pacientes
      WHERE "clinicaId" = ${actor.clinicaId}::uuid AND "borradoEn" IS NULL
        AND busqueda ILIKE ${patron} ESCAPE '\\'
      ORDER BY apellidos, nombres LIMIT ${limite}`;
    const ids = filas.map((f) => f.id);
    if (ids.length === 0) return [];
    const [pacientes, citas] = await Promise.all([
      this.prisma.paciente.findMany({
        where: { id: { in: ids }, clinicaId: actor.clinicaId },
      }),
      this.prisma.cita.findMany({
        where: {
          clinicaId: actor.clinicaId,
          pacienteId: { in: ids },
          borradoEn: null,
          estado: { in: ['AGENDADA', 'CONFIRMADA'] },
          inicio: { gte: new Date() },
        },
        orderBy: { inicio: 'asc' },
      }),
    ]);
    const orden = new Map(ids.map((id, i) => [id, i]));
    return pacientes
      .sort((a, b) => (orden.get(a.id) ?? 0) - (orden.get(b.id) ?? 0))
      .map((p) => {
        const c = citas.find((x) => x.pacienteId === p.id);
        return {
          id: p.id,
          nombres: p.nombres,
          apellidos: p.apellidos,
          telefonoParcial: telefonoParcial(p.telefono),
          proximaCita: c
            ? { id: c.id, inicio: c.inicio.toISOString(), doctorId: c.doctorId }
            : null,
        };
      });
  }

  async ficha(actor: UsuarioAutenticado, id: string) {
    exigirOperacion(actor.rol, 'PACIENTE_CREAR');
    const p = await this.prisma.paciente.findFirst({
      where: { id, clinicaId: actor.clinicaId, borradoEn: null },
    });
    if (!p) throw noEncontrado();
    const ahora = new Date();
    const base = {
      clinicaId: actor.clinicaId,
      pacienteId: id,
      borradoEn: null,
    };
    const [pasadas, futuras, cargos] = await Promise.all([
      this.prisma.cita.findMany({
        where: { ...base, inicio: { lt: ahora } },
        orderBy: { inicio: 'desc' },
        take: 50,
      }),
      this.prisma.cita.findMany({
        where: { ...base, inicio: { gte: ahora } },
        orderBy: { inicio: 'asc' },
      }),
      this.prisma.cargo.findMany({
        where: base,
        include: { pagos: { where: { borradoEn: null } } },
      }),
    ]);
    const saldo = saldoPaciente(cargos);
    const resp: Record<string, unknown> = {
      paciente: pacienteDto(p),
      esNuevo: p.primeraAtencionEn === null,
      citas: [...pasadas.reverse(), ...futuras].map((c) =>
        citaDto(c, actor.rol),
      ),
      cargosPendientes: cargos
        .filter((c) => c.estado === 'PENDIENTE')
        .map((c) => cargoDto(c, actor.rol)),
      saldo: centavosATexto(saldo),
    };
    if (esGestor(actor.rol))
      resp.retenido = centavosATexto(totalRetenido(cargos));
    return resp;
  }

  // ------------------------------------------------------------------ perfil (PE-01..07)

  private claveDatos(): string {
    return this.config.getOrThrow<string>('DATOS_PERSONALES_KEY');
  }

  private hmac(dpi: string): string {
    return hmacDpi(this.config.getOrThrow<string>('DPI_HMAC_KEY'), dpi);
  }

  /** Descifra un dato; si no cuadra (clave, AAD o formato) no devuelve nada y lo registra sin el valor. */
  private descifrar(aad: string, token: string | null): string | null {
    if (!token) return null;
    try {
      return descifrarDato(this.claveDatos(), aad, token);
    } catch {
      this.log.error(`No se pudo descifrar un dato (${aad.split(':')[0]})`);
      return null;
    }
  }

  /**
   * Mínimo privilegio: DPI completo solo para DOCTOR y ENCARGADA; los demás reciben los 4 últimos
   * dígitos enmascarados (`•••• •••• •1234`).
   */
  private dpiVisible(
    rol: UsuarioAutenticado['rol'],
    aad: string,
    token: string | null,
  ): string | null {
    const dpi = this.descifrar(aad, token);
    if (dpi === null) return null;
    return esGestor(rol) ? dpi : `•••• •••• •${dpi.slice(-4)}`;
  }

  /** Perfil completo (DPI completo solo aquí, y solo para gestores). Auditado: una fila por lectura. */
  async perfil(actor: UsuarioAutenticado, id: string, meta: MetaAuditoria) {
    exigirOperacion(actor.rol, 'PACIENTE_CREAR');
    const p = await this.prisma.paciente.findFirst({
      where: { id, clinicaId: actor.clinicaId, borradoEn: null },
    });
    if (!p) throw noEncontrado();
    const base = {
      clinicaId: actor.clinicaId,
      pacienteId: id,
      borradoEn: null,
    };
    const [clinica, tutores, historia, cargos, planesActivos] =
      await Promise.all([
        this.prisma.clinica.findUniqueOrThrow({
          where: { id: actor.clinicaId },
          select: { zonaHoraria: true },
        }),
        this.prisma.tutorPaciente.findMany({
          where: base,
          orderBy: { creadoEn: 'asc' },
        }),
        this.prisma.historiaClinica.findFirst({
          where: base,
          select: { alertas: true },
        }),
        this.prisma.cargo.findMany({
          where: base,
          include: { pagos: { where: { borradoEn: null } } },
        }),
        this.prisma.planTratamiento.count({
          where: { ...base, estado: 'ACEPTADO' },
        }),
      ]);
    const hoy = fechaLocal(Date.now(), clinica.zonaHoraria);
    const nacimiento = p.fechaNacimiento
      ? p.fechaNacimiento.toISOString().slice(0, 10)
      : null;
    const alertas = Array.isArray(historia?.alertas)
      ? (historia.alertas as Array<{ clave: string }>).map((a) => a.clave)
      : [];
    await this.auditoria.registrar({
      clinicaId: actor.clinicaId,
      usuarioId: actor.id,
      accion: 'PACIENTE_PERFIL_LEIDO',
      entidad: 'Paciente',
      entidadId: id,
      ...meta,
    });
    return {
      paciente: {
        ...pacienteDto(p),
        dpi: this.dpiVisible(actor.rol, aadPaciente(id), p.dpiCifrado),
        dpiParcial: dpiParcial(p.dpiFinal),
        correo: p.correo,
        ocupacion: p.ocupacion,
        estadoCivil: p.estadoCivil,
        municipioCodigo: p.municipioCodigo,
        fotoArchivoId: p.fotoArchivoId,
        edad: nacimiento ? calcularEdad(nacimiento, hoy) : null,
        esMenor: esMenorDeEdad(nacimiento, hoy),
        faltaFechaNacimiento: nacimiento === null,
      },
      tutores: tutores
        .filter((t) => t.borradoEn === null)
        .map((t) => ({
          id: t.id,
          nombre: t.nombre,
          parentesco: t.parentesco,
          celular: t.celular,
          dpi: this.dpiVisible(actor.rol, aadTutor(t.id), t.dpiCifrado),
        })),
      alertas,
      resumen: {
        saldo: centavosATexto(saldoPaciente(cargos)),
        planesActivos,
      },
    };
  }

  /** Reemplaza la lista de tutores (≤ 3). Un menor no puede quedar sin tutor (PE-05). */
  async editarTutores(
    actor: UsuarioAutenticado,
    id: string,
    dto: EditarTutoresDto,
    meta: MetaAuditoria,
  ) {
    exigirOperacion(actor.rol, 'PACIENTE_EDITAR');
    const entrada = dto.tutores.map((t) => {
      const celular = /^\d{8}$/.test(t.celular.replace(/[\s-]/g, ''))
        ? `+502${t.celular.replace(/[\s-]/g, '')}`
        : t.celular.replace(/[\s-]/g, '');
      if (!REGEX_TELEFONO.test(celular)) {
        throw errorAgenda(422, 'TELEFONO_INVALIDO', 'Teléfono no válido');
      }
      // undefined = conservar el DPI actual; null = borrarlo; texto = guardarlo.
      let dpi: string | null | undefined;
      if (t.dpi === null) dpi = null;
      else if (t.dpi !== undefined) {
        dpi = normalizarDpi(t.dpi);
        if (!dpi) {
          throw errorAgenda(
            422,
            'DPI_INVALIDO',
            'El DPI debe tener 13 dígitos',
          );
        }
      }
      return { ...t, celular, dpi };
    });
    return this.prisma.$transaction(async (tx) => {
      await bloquearClinica(tx, actor.clinicaId);
      const p = await exigirPaciente(tx, actor.clinicaId, id);
      if (p.version !== dto.versionEsperada) {
        throw versionDesactualizada(pacienteDto(p));
      }
      const clinica = await tx.clinica.findUniqueOrThrow({
        where: { id: actor.clinicaId },
        select: { zonaHoraria: true },
      });
      const nacimiento = p.fechaNacimiento
        ? p.fechaNacimiento.toISOString().slice(0, 10)
        : null;
      if (
        entrada.length === 0 &&
        esMenorDeEdad(nacimiento, fechaLocal(Date.now(), clinica.zonaHoraria))
      ) {
        throw errorAgenda(
          422,
          'TUTOR_REQUERIDO',
          'Un menor de edad requiere al menos un tutor',
        );
      }
      const actuales = await tx.tutorPaciente.findMany({
        where: { clinicaId: actor.clinicaId, pacienteId: id, borradoEn: null },
      });
      const ids = new Set(actuales.map((t) => t.id));
      // Un id que no es de ESTE paciente y ESTA clínica se trata como inexistente (404 uniforme).
      if (entrada.some((t) => t.id && !ids.has(t.id))) throw noEncontrado();
      const conservar = new Set(entrada.flatMap((t) => (t.id ? [t.id] : [])));
      const ahora = new Date();
      const retirados = actuales.filter((x) => !conservar.has(x.id));
      // Un no gestor no retira tutores con DPI (evita borrarlo omitiendo el tutor y recrearlo).
      if (!esGestor(actor.rol) && retirados.some((x) => x.dpiHmac)) {
        throw accionNoPermitida();
      }
      for (const t of retirados) {
        await tx.tutorPaciente.update({
          where: { id: t.id },
          data: { borradoEn: ahora },
        });
      }
      for (const t of entrada) {
        const tutorId = t.id ?? randomUUID();
        const previo = t.id ? actuales.find((x) => x.id === t.id) : undefined;
        const dpiHmac = t.dpi ? this.hmac(t.dpi) : t.dpi;
        // Un no gestor tampoco cambia nombre ni parentesco de un tutor con DPI (el celular sí).
        if (
          previo?.dpiHmac &&
          !esGestor(actor.rol) &&
          (t.nombre !== previo.nombre || t.parentesco !== previo.parentesco)
        ) {
          throw accionNoPermitida();
        }
        // La ASISTENTE solo registra un DPI que no existía; cambiarlo o borrarlo es de DOCTOR/ENCARGADA.
        if (t.dpi !== undefined && previo?.dpiHmac && !esGestor(actor.rol)) {
          throw accionNoPermitida();
        }
        const dpiCampos =
          t.dpi === undefined
            ? {}
            : t.dpi === null
              ? { dpiHmac: null, dpiCifrado: null }
              : {
                  dpiHmac,
                  dpiCifrado: cifrarDato(
                    this.claveDatos(),
                    aadTutor(tutorId),
                    t.dpi,
                  ),
                };
        const comunes = {
          nombre: t.nombre,
          parentesco: t.parentesco,
          celular: t.celular,
          ...dpiCampos,
        };
        if (t.id) {
          await tx.tutorPaciente.update({
            where: { id: t.id },
            data: { ...comunes, version: { increment: 1 } },
          });
        } else {
          await tx.tutorPaciente.create({
            data: {
              id: tutorId,
              clinicaId: actor.clinicaId,
              pacienteId: id,
              ...comunes,
            },
          });
        }
      }
      const nuevo = await tx.paciente.update({
        where: { id, clinicaId: actor.clinicaId },
        data: { version: { increment: 1 } },
      });
      await this.auditoria.registrar(
        {
          clinicaId: actor.clinicaId,
          usuarioId: actor.id,
          accion: 'PACIENTE_TUTORES_EDITADOS',
          entidad: 'Paciente',
          entidadId: id,
          cambio: { cantidad: entrada.length },
          ...meta,
        },
        tx,
      );
      const tutores = await tx.tutorPaciente.findMany({
        where: { clinicaId: actor.clinicaId, pacienteId: id, borradoEn: null },
        orderBy: { creadoEn: 'asc' },
      });
      return {
        version: nuevo.version,
        tutores: tutores.map((t) => ({
          id: t.id,
          nombre: t.nombre,
          parentesco: t.parentesco,
          celular: t.celular,
          dpi: this.dpiVisible(actor.rol, aadTutor(t.id), t.dpiCifrado),
        })),
      };
    });
  }

  /** Sube o reemplaza la foto (JPEG/PNG re-codificado). 503 si R2 no está configurado. */
  async subirFoto(
    actor: UsuarioAutenticado,
    id: string,
    contenido: Buffer | undefined,
    meta: MetaAuditoria,
  ) {
    exigirOperacion(actor.rol, 'PACIENTE_EDITAR');
    this.archivos.exigirHabilitado();
    const previo = await this.prisma.paciente.findFirst({
      where: { id, clinicaId: actor.clinicaId, borradoEn: null },
      select: { id: true, foto: { select: { claveObjeto: true } } },
    });
    if (!previo) throw noEncontrado();
    const { archivo, resultado } = await this.archivos.subirImagen(
      {
        clinicaId: actor.clinicaId,
        proposito: 'FOTO_PACIENTE',
        pacienteId: id,
        usuarioId: actor.id,
        contenido,
      },
      meta,
      async (tx, a) => {
        await bloquearClinica(tx, actor.clinicaId);
        const anterior = await tx.paciente.findFirstOrThrow({
          where: { id, clinicaId: actor.clinicaId, borradoEn: null },
          select: { fotoArchivoId: true },
        });
        const p = await tx.paciente.update({
          where: { id, clinicaId: actor.clinicaId },
          data: { fotoArchivoId: a.id, version: { increment: 1 } },
        });
        if (anterior.fotoArchivoId) {
          await tx.archivo.update({
            where: { id: anterior.fotoArchivoId },
            data: { borradoEn: new Date() },
          });
        }
        await this.auditoria.registrar(
          {
            clinicaId: actor.clinicaId,
            usuarioId: actor.id,
            accion: 'PACIENTE_EDITADO',
            entidad: 'Paciente',
            entidadId: id,
            cambio: { camposCambiados: ['fotoArchivoId'] },
            ...meta,
          },
          tx,
        );
        return p.version;
      },
    );
    if (previo.foto) await this.archivos.borrarObjeto(previo.foto.claveObjeto);
    return { archivoId: archivo.id, version: resultado };
  }
}
