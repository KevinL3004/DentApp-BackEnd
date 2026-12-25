import { Prisma } from '../../generated/prisma/client';
import type { UsuarioAutenticado } from '../auth/auth.tipos';
import { MetaComando } from './comando';
import { errorAgenda } from './errores';
import { motivosFueraDeHorario, sugerir } from './espacios/espacios';
import { cargarContextoHorario, ContextoHorario } from './horario-contexto';
import { MARGEN_DURACION_MAX_MS } from './rangos';

export type TipoConflicto =
  'SOLAPE_DOCTOR' | 'SOLAPE_SILLON' | 'FUERA_DE_HORARIO';

export interface PeticionAgendamiento {
  clinicaId: string;
  /** Solo se usa `id` (cupo de conflictos): el portal pasa la cuenta del paciente. */
  actor: Pick<UsuarioAutenticado, 'id'>;
  meta: MetaComando;
  citaId?: string;
  pacienteId: string;
  doctorId: string;
  sillonId: string | null;
  inicio: Date;
  fin: Date;
  confirmarFueraDeHorario: boolean;
  sobrecupoMotivo?: string;
  /** El nombre de la regla de conflicto solo aplica al guardar (no al revalidar). */
  permitirConflicto: boolean;
  maxConflictos: number;
}

export interface Evaluacion {
  fueraDeHorario: boolean;
  sobrecupo: boolean;
  sobrecupoMotivo: string | null;
  conflicto: TipoConflicto | null;
  avisos: string[];
}

/** "<epoca>:<valor>" → valor, o null si no tiene la forma. */
export function valorDeCursor(
  cursor: string | null | undefined,
): number | null {
  const m = /^[0-9a-f-]{36}:(\d{1,10})$/i.exec(cursor ?? '');
  return m ? Number(m[1]) : null;
}

/**
 * Pasos 5–8 de las validaciones de servidor (docs/api/agenda.md §7.2): horario y bloqueos,
 * solape del doctor, solape del sillón y aviso del paciente. Lee bajo el candado de la clínica.
 */
export async function evaluarAgendamiento(
  tx: Prisma.TransactionClient,
  p: PeticionAgendamiento,
): Promise<Evaluacion> {
  const inicioMs = p.inicio.getTime();
  const finMs = p.fin.getTime();
  const ctx = await cargarContextoHorario(tx, p.clinicaId, p.inicio, p.fin);
  const otras = ctx.citas.filter((c) => c.id !== p.citaId);
  const fh = motivosFueraDeHorario({
    zona: ctx.zona,
    horarioClinica: ctx.horarioClinica,
    horariosDoctor: ctx.horariosDoctor,
    bloqueos: ctx.bloqueos,
    cita: { doctorId: p.doctorId, inicio: inicioMs, fin: finMs },
  });
  const choquesDoctor = otras.filter((c) => c.doctorId === p.doctorId);
  const choquesSillon = p.sillonId
    ? otras.filter((c) => c.sillonId === p.sillonId)
    : [];
  const choquesPaciente = otras.filter(
    (c) => c.pacienteId === p.pacienteId && c.doctorId !== p.doctorId,
  );

  let fueraDeHorario = false;
  let sobrecupo = false;
  const sinResolver: TipoConflicto[] = [];
  if (fh.motivos.length > 0) {
    if (p.confirmarFueraDeHorario) fueraDeHorario = true;
    else sinResolver.push('FUERA_DE_HORARIO');
  }
  if (choquesDoctor.length > 0) {
    if (p.sobrecupoMotivo) sobrecupo = true;
    else sinResolver.push('SOLAPE_DOCTOR');
  }
  if (choquesSillon.length > 0) sinResolver.push('SOLAPE_SILLON');

  const avisos = choquesPaciente.length > 0 ? ['PACIENTE_CON_OTRA_CITA'] : [];
  const base = {
    fueraDeHorario,
    sobrecupo,
    sobrecupoMotivo: sobrecupo ? (p.sobrecupoMotivo ?? null) : null,
    avisos,
  };
  if (sinResolver.length === 0) return { ...base, conflicto: null };

  // ¿Se guarda marcada como conflicto? (S1, H-04): solo operaciones sin red cuyo choque el
  // teléfono no podía conocer (todas las filas con las que choca son posteriores a su cursor).
  if (p.permitirConflicto && p.meta.esSync && p.meta.sinRed) {
    const base0 = p.meta.fronteraCursor ?? null;
    const seqs: number[] = [];
    if (sinResolver.includes('FUERA_DE_HORARIO')) {
      seqs.push(
        ...fh.bloqueosEnChoque.map(
          (b) =>
            ctx.bloqueos.find(
              (x) =>
                x.inicio === b.inicio && x.fin === b.fin && x.tipo === b.tipo,
            )?.cambioSeq ?? 0,
        ),
      );
      if (fh.motivos.some((m) => m !== 'BLOQUEO')) {
        seqs.push(ctx.horarioSeq[p.doctorId] ?? ctx.horarioSeq.clinica ?? 0);
      }
    }
    if (sinResolver.includes('SOLAPE_DOCTOR'))
      seqs.push(...choquesDoctor.map((c) => c.cambioSeq));
    if (sinResolver.includes('SOLAPE_SILLON'))
      seqs.push(...choquesSillon.map((c) => c.cambioSeq));
    if (base0 !== null && seqs.every((s) => s > base0)) {
      await exigirCupoConflictos(tx, p);
      const conflicto = (
        ['SOLAPE_DOCTOR', 'SOLAPE_SILLON', 'FUERA_DE_HORARIO'] as const
      ).find((c) => sinResolver.includes(c))!;
      return { ...base, conflicto };
    }
  }

  // Rechazo en el orden de la especificación: horario, doctor, sillón.
  if (sinResolver.includes('FUERA_DE_HORARIO')) {
    throw errorAgenda(
      409,
      'FUERA_DE_HORARIO',
      'Fuera del horario de atención',
      {
        motivos: fh.motivos,
        bloqueoIds: ctx.bloqueos
          .filter((b) =>
            fh.bloqueosEnChoque.some(
              (x) =>
                x.inicio === b.inicio && x.fin === b.fin && x.tipo === b.tipo,
            ),
          )
          .map((b) => b.id),
      },
    );
  }
  if (sinResolver.includes('SOLAPE_DOCTOR')) {
    throw errorAgenda(
      409,
      'SOLAPE_DOCTOR',
      'El doctor ya tiene una cita en ese horario',
      {
        citas: choquesDoctor.map((c) => ({
          id: c.id,
          inicio: new Date(c.inicio).toISOString(),
          fin: new Date(c.fin).toISOString(),
        })),
        sugerencias: await sugerenciasDoctor(tx, p, ctx, inicioMs, finMs),
      },
    );
  }
  const ocupados = new Set(
    (await sillonesOcupados(tx, p.clinicaId, p.inicio, p.fin, p.citaId)).filter(
      Boolean,
    ),
  );
  const libres = await tx.sillon.findMany({
    where: {
      clinicaId: p.clinicaId,
      activo: true,
      borradoEn: null,
      id: { notIn: [...ocupados] as string[] },
    },
    select: { id: true },
  });
  throw errorAgenda(409, 'SOLAPE_SILLON', 'El sillón ya está ocupado', {
    sillonesLibres: libres.map((s) => s.id),
  });
}

async function sillonesOcupados(
  tx: Prisma.TransactionClient,
  clinicaId: string,
  inicio: Date,
  fin: Date,
  excluir?: string,
) {
  const citas = await tx.cita.findMany({
    where: {
      clinicaId,
      borradoEn: null,
      estado: { in: ['SOLICITADA', 'AGENDADA', 'CONFIRMADA'] },
      sillonId: { not: null },
      inicio: {
        lt: fin,
        gt: new Date(inicio.getTime() - MARGEN_DURACION_MAX_MS),
      },
      fin: { gt: inicio },
      ...(excluir ? { id: { not: excluir } } : {}),
    },
    select: { sillonId: true },
  });
  return citas.map((c) => c.sillonId as string);
}

async function sugerenciasDoctor(
  tx: Prisma.TransactionClient,
  p: PeticionAgendamiento,
  ctx: ContextoHorario,
  inicioMs: number,
  finMs: number,
) {
  const desde = new Date(inicioMs - 24 * 3_600_000);
  const hasta = new Date(inicioMs + 17 * 24 * 3_600_000);
  const amplio = await cargarContextoHorario(tx, p.clinicaId, desde, hasta);
  const duracion = Math.round((finMs - inicioMs) / 60_000);
  return sugerir({
    doctorId: p.doctorId,
    desde: inicioMs,
    duracionMin: duracion,
    n: 3,
    zona: ctx.zona,
    ahora: Date.now(),
    horarioClinica: amplio.horarioClinica,
    horariosDoctor: amplio.horariosDoctor,
    bloqueos: amplio.bloqueos,
    citas: amplio.citas.filter((c) => c.id !== p.citaId),
  }).map((r) => ({
    inicio: new Date(r.ini).toISOString(),
    fin: new Date(r.fin).toISOString(),
  }));
}

/** Tope de citas o bloqueos en conflicto sin resolver por usuario (S15). */
export async function exigirCupoConflictos(
  tx: Prisma.TransactionClient,
  p: {
    clinicaId: string;
    actor: Pick<UsuarioAutenticado, 'id'>;
    maxConflictos: number;
  },
) {
  const [c, b] = await Promise.all([
    tx.cita.count({
      where: {
        clinicaId: p.clinicaId,
        creadoPorId: p.actor.id,
        conflicto: { not: null },
        estado: { in: ['AGENDADA', 'CONFIRMADA'] },
        borradoEn: null,
      },
    }),
    tx.bloqueo.count({
      where: {
        clinicaId: p.clinicaId,
        creadoPorId: p.actor.id,
        conflicto: true,
        borradoEn: null,
        // Los bloqueos importados de Google no cuentan: una importación con muchos choques no debe
        // dejar sin cupo al usuario que la inició para sus propios conflictos sin red.
        origen: { not: 'GOOGLE' },
      },
    }),
  ]);
  if (c + b >= p.maxConflictos) {
    throw errorAgenda(
      422,
      'DEMASIADOS_CONFLICTOS',
      'Demasiados conflictos sin resolver',
    );
  }
}
