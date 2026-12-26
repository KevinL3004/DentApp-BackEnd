import { Prisma } from '../../../generated/prisma/client';
import {
  aUtc,
  esFechaValida,
  fechaLocal,
  sumarDias,
} from '../../../common/zona';
import { PrismaService } from '../../../prisma/prisma.service';
import { errorAgenda } from '../../agenda/errores';
import { calcularDia } from '../../agenda/espacios/espacios';
import { cargarContextoHorario } from '../../agenda/horario-contexto';

export const MAX_DIAS_PORTAL = 30;
const MS_HORA = 3_600_000;

export interface TramoPortal {
  inicio: number;
  doctorIds: string[];
}
export interface DiaPortal {
  fecha: string;
  tramos: TramoPortal[];
}

/** Valida `desde`/`hasta` del portal: fechas válidas, ≤ 30 días de ancho y sin pasar de hoy + 30 días. */
export function exigirRangoPortal(
  desde: string,
  hasta: string,
  hoy: string,
): void {
  if (
    !esFechaValida(desde) ||
    !esFechaValida(hasta) ||
    hasta < desde ||
    sumarDias(desde, MAX_DIAS_PORTAL) < hasta ||
    sumarDias(hoy, MAX_DIAS_PORTAL) < hasta
  ) {
    throw errorAgenda(422, 'RANGO_INVALIDO', 'Rango de fechas no válido');
  }
}

/**
 * Tramos libres de 30 min por día para el portal: el MISMO cálculo que la agenda del personal
 * (`calcularDia`: horario, pausas, bloqueos y citas SOLICITADA/AGENDADA/CONFIRMADA), con solo los
 * tramos que empiezan desde `ahora + anticipación`. Nunca devuelve datos de pacientes ni de citas.
 */
export async function tramosLibres(
  db: Prisma.TransactionClient | PrismaService,
  p: {
    clinicaId: string;
    desde: string;
    hasta: string;
    doctorId?: string;
    anticipacionHoras: number;
    ahora?: number;
  },
): Promise<{ zona: string; dias: DiaPortal[] }> {
  const ahora = p.ahora ?? Date.now();
  const clinica = await db.clinica.findUniqueOrThrow({
    where: { id: p.clinicaId },
    select: { zonaHoraria: true },
  });
  const zona = clinica.zonaHoraria;
  const ini = new Date(aUtc(p.desde, 0, zona));
  const fin = new Date(aUtc(sumarDias(p.hasta, 1), 0, zona));
  const [ctx, doctores] = await Promise.all([
    cargarContextoHorario(db, p.clinicaId, ini, fin),
    db.usuario.findMany({
      where: {
        clinicaId: p.clinicaId,
        rol: 'DOCTOR',
        borradoEn: null,
        ...(p.doctorId ? { id: p.doctorId } : {}),
      },
      select: { id: true },
      orderBy: [{ nombre: 'asc' }, { id: 'asc' }],
    }),
  ]);
  const minimo = ahora + p.anticipacionHoras * MS_HORA;
  const dias: DiaPortal[] = [];
  for (let f = p.desde; f <= p.hasta; f = sumarDias(f, 1)) {
    const r = calcularDia({
      fecha: f,
      zona,
      ahora,
      duracionMin: null,
      doctores: doctores.map((d) => d.id),
      horarioClinica: ctx.horarioClinica,
      horariosDoctor: ctx.horariosDoctor,
      bloqueos: ctx.bloqueos,
      citas: ctx.citas,
    });
    dias.push({
      fecha: f,
      tramos: r.todos
        .filter((t) => t.inicio >= minimo)
        .map((t) => ({ inicio: t.inicio, doctorIds: t.doctorIds })),
    });
  }
  return { zona, dias };
}

/** Día local (YYYY-MM-DD) de un instante en la zona de la clínica. */
export const diaLocal = (ms: number, zona: string) => fechaLocal(ms, zona);
