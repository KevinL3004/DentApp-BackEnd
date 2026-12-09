import { Injectable } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Max, Min } from 'class-validator';
import { Prisma } from '../../generated/prisma/client';
import { Rol } from '../../generated/prisma/enums';
import { aUtc, esFechaValida, sumarDias } from '../../common/zona';
import { PrismaService } from '../../prisma/prisma.service';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { errorAgenda, noEncontrado } from './errores';
import { calcularDia, longitudTramo, sugerir } from './espacios/espacios';
import { cargarContextoHorario } from './horario-contexto';
import { cargoDto, citaDto, pacienteDto, pagoDto } from './mapeo';
import { exigirOperacion } from './permisos';
import { instanteDeConsulta } from './rangos';

const MS_DIA = 86_400_000;
const aNumero = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? Number(value) : value;

export class CitasRangoDto {
  /** Instantes ISO-8601; se validan en el servicio (422 RANGO_INVALIDO). */
  @IsString() desde!: string;
  @IsString() hasta!: string;
  @IsOptional() @IsUUID() doctorId?: string;
}
export class EspaciosDto {
  /** Fechas YYYY-MM-DD; se validan en el servicio (422 RANGO_INVALIDO). */
  @IsString() desde!: string;
  @IsString() hasta!: string;
  @IsOptional() @IsUUID() doctorId?: string;
  @IsOptional()
  @Transform(aNumero)
  @IsInt()
  @Min(15)
  @Max(240)
  duracionMin?: number;
}
export class SugerenciasDto {
  @IsUUID() doctorId!: string;
  @IsString() desde!: string;
  @IsOptional()
  @Transform(aNumero)
  @IsInt()
  @Min(15)
  @Max(240)
  duracionMin?: number;
  @IsOptional() @Transform(aNumero) @IsInt() @Min(1) @Max(10) n?: number;
}
void IsString;

type Cliente = Prisma.TransactionClient | PrismaService;

/** Citas con sus dependencias (pacientes, cargos y pagos): lo usan las consultas y la sincronización. */
export async function dependenciasDeCitas(
  db: Cliente,
  clinicaId: string,
  rol: Rol,
  citas: { id: string; pacienteId: string }[],
  extraPacientes: string[] = [],
) {
  const pacienteIds = [
    ...new Set([...citas.map((c) => c.pacienteId), ...extraPacientes]),
  ];
  const [pacientes, cargos] = await Promise.all([
    db.paciente.findMany({ where: { id: { in: pacienteIds }, clinicaId } }),
    db.cargo.findMany({
      where: {
        clinicaId,
        OR: [
          { citaId: { in: citas.map((c) => c.id) } },
          {
            pacienteId: { in: pacienteIds },
            estado: 'PENDIENTE',
            borradoEn: null,
          },
        ],
      },
    }),
  ]);
  const pagos = await db.pago.findMany({
    where: { clinicaId, cargoId: { in: cargos.map((c) => c.id) } },
  });
  return {
    pacientes: pacientes.map(pacienteDto),
    cargos: cargos.map((c) => cargoDto(c, rol)),
    pagos: pagos.map((p) => pagoDto(p, rol)),
  };
}

@Injectable()
export class ConsultaService {
  constructor(private readonly prisma: PrismaService) {}

  async citas(actor: UsuarioAutenticado, q: CitasRangoDto) {
    exigirOperacion(actor.rol, 'CITA_CREAR');
    const desde = instanteDeConsulta(q.desde);
    const hasta = instanteDeConsulta(q.hasta);
    if (hasta <= desde || hasta.getTime() - desde.getTime() > 62 * MS_DIA) {
      throw errorAgenda(422, 'RANGO_INVALIDO', 'Rango de fechas no válido');
    }
    const citas = await this.prisma.cita.findMany({
      where: {
        clinicaId: actor.clinicaId,
        borradoEn: null,
        inicio: { gte: desde, lt: hasta },
        ...(q.doctorId ? { doctorId: q.doctorId } : {}),
      },
      orderBy: { inicio: 'asc' },
    });
    return {
      citas: citas.map((c) => citaDto(c, actor.rol)),
      ...(await dependenciasDeCitas(
        this.prisma,
        actor.clinicaId,
        actor.rol,
        citas,
      )),
    };
  }

  async cita(actor: UsuarioAutenticado, id: string) {
    exigirOperacion(actor.rol, 'CITA_CREAR');
    const c = await this.prisma.cita.findFirst({
      where: { id, clinicaId: actor.clinicaId, borradoEn: null },
    });
    if (!c) throw noEncontrado();
    return {
      citas: [citaDto(c, actor.rol)],
      ...(await dependenciasDeCitas(this.prisma, actor.clinicaId, actor.rol, [
        c,
      ])),
    };
  }

  async espacios(actor: UsuarioAutenticado, q: EspaciosDto) {
    exigirOperacion(actor.rol, 'CITA_CREAR');
    if (
      !esFechaValida(q.desde) ||
      !esFechaValida(q.hasta) ||
      q.hasta < q.desde ||
      sumarDias(q.desde, 62) < q.hasta
    ) {
      throw errorAgenda(422, 'RANGO_INVALIDO', 'Rango de fechas no válido');
    }
    const clinica = await this.prisma.clinica.findUniqueOrThrow({
      where: { id: actor.clinicaId },
    });
    const zona = clinica.zonaHoraria;
    const ini = new Date(aUtc(q.desde, 0, zona));
    const fin = new Date(aUtc(sumarDias(q.hasta, 1), 0, zona));
    const [ctx, doctores] = await Promise.all([
      cargarContextoHorario(this.prisma, actor.clinicaId, ini, fin),
      this.prisma.usuario.findMany({
        where: {
          clinicaId: actor.clinicaId,
          rol: 'DOCTOR',
          borradoEn: null,
          ...(q.doctorId ? { id: q.doctorId } : {}),
        },
        select: { id: true },
        orderBy: { nombre: 'asc' },
      }),
    ]);
    if (q.doctorId && doctores.length === 0) throw noEncontrado();
    const L = longitudTramo(q.duracionMin);
    const dias = [];
    for (let f = q.desde; f <= q.hasta; f = sumarDias(f, 1)) {
      const r = calcularDia({
        fecha: f,
        zona,
        ahora: Date.now(),
        duracionMin: q.duracionMin ?? null,
        doctores: doctores.map((d) => d.id),
        horarioClinica: ctx.horarioClinica,
        horariosDoctor: ctx.horariosDoctor,
        bloqueos: ctx.bloqueos,
        citas: ctx.citas,
      });
      dias.push({
        fecha: f,
        citasActivas: r.citasActivas,
        hayLibres: r.hayLibres,
        cerrado: r.cerrado,
        bloqueos: r.bloqueos.map((tipo) => ({ tipo })),
        huecos: r.todos.map((t) => ({
          inicio: new Date(t.inicio).toISOString(),
          fin: new Date(t.inicio + L).toISOString(),
          doctorIds: t.doctorIds,
        })),
      });
    }
    return { dias };
  }

  async sugerencias(actor: UsuarioAutenticado, q: SugerenciasDto) {
    exigirOperacion(actor.rol, 'CITA_CREAR');
    const d = await this.prisma.usuario.findFirst({
      where: {
        id: q.doctorId,
        clinicaId: actor.clinicaId,
        rol: 'DOCTOR',
        borradoEn: null,
      },
      select: { id: true },
    });
    if (!d) throw noEncontrado();
    const desde = instanteDeConsulta(q.desde);
    const ctx = await cargarContextoHorario(
      this.prisma,
      actor.clinicaId,
      new Date(desde.getTime() - MS_DIA),
      new Date(desde.getTime() + 17 * MS_DIA),
    );
    const r = sugerir({
      doctorId: q.doctorId,
      desde: desde.getTime(),
      duracionMin: q.duracionMin,
      n: q.n ?? 3,
      zona: ctx.zona,
      ahora: Date.now(),
      horarioClinica: ctx.horarioClinica,
      horariosDoctor: ctx.horariosDoctor,
      bloqueos: ctx.bloqueos,
      citas: ctx.citas,
    });
    return {
      sugerencias: r.map((x) => ({
        inicio: new Date(x.ini).toISOString(),
        fin: new Date(x.fin).toISOString(),
      })),
    };
  }
}
