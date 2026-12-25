import { Prisma } from '../../generated/prisma/client';
import { MARGEN_DURACION_MAX_MS } from './rangos';
import type { BloqueoEspacio, CitaEspacio, Horario } from './espacios/espacios';

export interface BloqueoCtx extends BloqueoEspacio {
  id: string;
  cambioSeq: number;
}
export interface CitaCtx extends CitaEspacio {
  id: string;
  cambioSeq: number;
  pacienteId: string;
  sillonId: string | null;
}
export interface ContextoHorario {
  zona: string;
  horarioClinica?: Horario;
  horariosDoctor: Record<string, Horario | undefined>;
  /** cambioSeq del horario aplicado ('clinica' o id de doctor). */
  horarioSeq: Record<string, number>;
  bloqueos: BloqueoCtx[];
  citas: CitaCtx[];
}

// SOLICITADA (apartada desde el portal) ocupa horario igual que una cita activa.
const ESTADOS_ACTIVOS = ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'] as const;

/** Lee horarios, bloqueos y citas activas que tocan [desde, hasta) (todos los de la clínica). */
export async function cargarContextoHorario(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  desde: Date,
  hasta: Date,
): Promise<ContextoHorario> {
  const [clinica, horarios, bloqueos, citas] = await Promise.all([
    tx.clinica.findUniqueOrThrow({
      where: { id: clinicaId },
      select: { zonaHoraria: true },
    }),
    tx.horarioAtencion.findMany({ where: { clinicaId, borradoEn: null } }),
    tx.bloqueo.findMany({
      where: {
        clinicaId,
        borradoEn: null,
        inicio: { lt: hasta },
        fin: { gt: desde },
      },
    }),
    tx.cita.findMany({
      where: {
        clinicaId,
        borradoEn: null,
        estado: { in: [...ESTADOS_ACTIVOS] },
        inicio: {
          lt: hasta,
          gt: new Date(desde.getTime() - MARGEN_DURACION_MAX_MS),
        },
        fin: { gt: desde },
      },
    }),
  ]);
  const ctx: ContextoHorario = {
    zona: clinica.zonaHoraria,
    horariosDoctor: {},
    horarioSeq: {},
    bloqueos: bloqueos.map((b) => ({
      id: b.id,
      doctorId: b.doctorId,
      inicio: b.inicio.getTime(),
      fin: b.fin.getTime(),
      tipo: b.tipo,
      cambioSeq: b.cambioSeq,
    })),
    citas: citas.map((c) => ({
      id: c.id,
      doctorId: c.doctorId,
      inicio: c.inicio.getTime(),
      fin: c.fin.getTime(),
      estado: c.estado,
      cambioSeq: c.cambioSeq,
      pacienteId: c.pacienteId,
      sillonId: c.sillonId,
    })),
  };
  for (const h of horarios) {
    const horario = { dias: h.dias } as unknown as Horario;
    if (h.doctorId === null) {
      ctx.horarioClinica = horario;
      ctx.horarioSeq.clinica = h.cambioSeq;
    } else {
      ctx.horariosDoctor[h.doctorId] = horario;
      ctx.horarioSeq[h.doctorId] = h.cambioSeq;
    }
  }
  return ctx;
}
