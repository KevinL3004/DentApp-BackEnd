import type { Rol } from '../../generated/prisma/enums';
import { ROLES_GESTORES } from '../auth/auth.constants';
import {
  fechaLocal,
  inicioDelDiaUtc,
  partesLocales,
  sumarDias,
} from '../../common/zona';

/** Rango semiabierto [desde, hasta) en ms UTC. */
export interface Rango {
  desde: number;
  hasta: number;
}

export interface RangosInicio {
  /** Fecha local de hoy, "YYYY-MM-DD". */
  fecha: string;
  hoy: Rango;
  mes: Rango;
  /** 7 días desde hoy (incluido), contiguos. */
  semana: (Rango & { fecha: string })[];
}

const DIAS_SEMANA = 7;

/**
 * Rangos de la pantalla de inicio en la zona de la clínica (como la agenda: medianoche local → UTC con
 * `aUtc`). Pura; los días con cambio de horario duran 23 o 25 h.
 */
export function rangosInicio(ahoraMs: number, zona: string): RangosInicio {
  const fecha = fechaLocal(ahoraMs, zona);
  const dia = (f: string) => ({
    fecha: f,
    desde: inicioDelDiaUtc(f, zona),
    hasta: inicioDelDiaUtc(sumarDias(f, 1), zona),
  });
  const semana = Array.from({ length: DIAS_SEMANA }, (_, i) =>
    dia(sumarDias(fecha, i)),
  );
  const { y, m } = partesLocales(ahoraMs, zona);
  const primero = `${y}-${String(m).padStart(2, '0')}-01`;
  const siguiente =
    m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
  return {
    fecha,
    hoy: { desde: semana[0].desde, hasta: semana[0].hasta },
    mes: {
      desde: inicioDelDiaUtc(primero, zona),
      hasta: inicioDelDiaUtc(siguiente, zona),
    },
    semana,
  };
}

/** "HH:mm" de un instante en la zona de la clínica. */
export function horaLocal(ms: number, zona: string): string {
  const { h, mi } = partesLocales(ms, zona);
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

/**
 * Totales de dinero de la clínica = «Reportes BI» de la matriz de Auth (C): DOCTOR y ENCARGADA; la
 * ASISTENTE no (sin acceso). Su estado de cuenta por paciente no cambia (sigue siendo de todo el personal).
 */
export const puedeVerFinanzas = (rol: Rol): boolean =>
  ROLES_GESTORES.includes(rol);

export interface MontoPaciente {
  pacienteId: string;
  centavos: number;
}

/**
 * Saldo pendiente de la clínica (centavos) = Σ max(0, saldo del paciente), con la misma fórmula que
 * `saldoPaciente` (`pagos/saldo.ts`), reescrita por paciente:
 *   saldo = Σ monto de cargos vigentes − Σ pagos vigentes que cuentan (de cargos PENDIENTE/PAGADO, estén
 *   o no aplicados como abono, y abonos sin cargo).
 * Un saldo a favor no compensa la deuda de otro paciente.
 */
export function saldoPendienteTotal(
  cargos: MontoPaciente[],
  pagos: MontoPaciente[],
): number {
  const saldo = new Map<string, number>();
  for (const c of cargos) {
    saldo.set(c.pacienteId, (saldo.get(c.pacienteId) ?? 0) + c.centavos);
  }
  for (const p of pagos) {
    saldo.set(p.pacienteId, (saldo.get(p.pacienteId) ?? 0) - p.centavos);
  }
  let total = 0;
  for (const s of saldo.values()) if (s > 0) total += s;
  return total;
}
