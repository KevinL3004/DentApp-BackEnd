import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { centavosATexto } from '../../common/dinero';
import { escaparLike, normalizar } from '../../common/texto';
import { esUuidV4 } from '../../common/uuid';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { AuditarAgenda } from '../agenda/auditar';
import { ComandosService, MetaComando } from '../agenda/comando';
import {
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
import { CrearPacienteDto, EditarPacienteDto } from './pacientes.dto';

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
  ) {}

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
    return this.comandos.ejecutar(
      {
        actor,
        meta,
        tipo: 'PACIENTE_EDITAR',
        opId: dto.opId,
        entidadId: id,
        versionEsperada: dto.versionEsperada,
        datos: datosDe(dto),
      },
      async (tx) => {
        const p = await exigirPaciente(tx, actor.clinicaId, id);
        if (p.version !== dto.versionEsperada)
          throw versionDesactualizada(pacienteDto(p));
        if (dto.telefono !== undefined && !REGEX_TELEFONO.test(dto.telefono)) {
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
    );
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
}
