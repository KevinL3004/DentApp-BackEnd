import type {
  Cargo,
  PlanLinea,
  PlanTratamiento,
} from '../../generated/prisma/client';
import { decimalATexto } from '../../common/dinero';
import { calcularTotales } from './plan-reglas';

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const dia = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export type CargoConPagos = Cargo & {
  pagos: { monto: { toString(): string }; anuladoEn: Date | null }[];
};

export function lineaDto(l: PlanLinea, cargo?: Cargo) {
  return {
    id: l.id,
    catalogoId: l.catalogoId,
    nombre: l.nombre,
    piezas: l.piezas,
    fechaProgramada: dia(l.fechaProgramada),
    precio: decimalATexto(l.precio),
    descuento: decimalATexto(l.descuento),
    montoCobrar: decimalATexto(l.montoCobrar),
    precioMotivo: l.precioMotivo,
    estado: l.estado,
    realizadaEn: dia(l.realizadaEn),
    realizadaPorId: l.realizadaPorId,
    quitadaMotivo: l.quitadaMotivo,
    orden: l.orden,
    cargoId: cargo?.id ?? null,
    version: l.version,
  };
}

export function planDto(p: {
  plan: PlanTratamiento & {
    lineas: PlanLinea[];
    doctor: { id: string; nombre: string; colegiado: string | null };
  };
  cargos: CargoConPagos[];
  venceEn: Date | null;
  cubiertoPorAbono?: Map<string, number>;
}) {
  const { plan } = p;
  const vigentes = p.cargos.filter((c) => c.estado !== 'ANULADO');
  return {
    id: plan.id,
    pacienteId: plan.pacienteId,
    estado: plan.estado,
    version: plan.version,
    doctorTratante: {
      id: plan.doctor.id,
      nombre: plan.doctor.nombre,
      colegiado: plan.doctor.colegiado,
    },
    creadoEn: iso(plan.creadoEn),
    aceptadoEn: iso(plan.aceptadoEn),
    aceptadoMedio: plan.aceptadoMedio,
    aceptadoPorId: plan.aceptadoPorId,
    rechazoMotivoId: plan.rechazoMotivoId,
    rechazoMotivoTexto: plan.rechazoMotivoTexto,
    vencidoEn: iso(plan.vencidoEn),
    reactivadoEn: iso(plan.reactivadoEn),
    venceEn: iso(p.venceEn),
    lineas: plan.lineas.map((l) =>
      lineaDto(
        l,
        vigentes.find((c) => c.planLineaId === l.id),
      ),
    ),
    totales: calcularTotales({
      lineas: plan.lineas,
      cargos: p.cargos,
      cubiertoPorAbono: p.cubiertoPorAbono,
    }),
  };
}

export type PlanDto = ReturnType<typeof planDto>;
