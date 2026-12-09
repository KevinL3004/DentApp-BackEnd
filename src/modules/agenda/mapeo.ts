import type {
  Bloqueo,
  CatalogoEntrada,
  Cargo,
  Cita,
  HorarioAtencion,
  Paciente,
  Pago,
  Sillon,
} from '../../generated/prisma/client';
import { Rol } from '../../generated/prisma/enums';
import { decimalATexto } from '../../common/dinero';
import { esGestor } from './permisos';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function pacienteDto(p: Paciente) {
  return {
    id: p.id,
    nombres: p.nombres,
    apellidos: p.apellidos,
    telefono: p.telefono,
    fechaNacimiento: p.fechaNacimiento
      ? p.fechaNacimiento.toISOString().slice(0, 10)
      : null,
    origenId: p.origenId,
    origenTexto: p.origenTexto,
    campanaOrigen: p.campanaOrigen,
    aceptaWhatsapp: p.aceptaWhatsapp,
    aceptaWhatsappPorId: p.aceptaWhatsappPorId,
    aceptaWhatsappEn: iso(p.aceptaWhatsappEn),
    nota: p.nota,
    primeraAtencionEn: iso(p.primeraAtencionEn),
    creadoPorId: p.creadoPorId,
    creadoEn: iso(p.creadoEn),
    actualizadoEn: iso(p.actualizadoEn),
    version: p.version,
    cambioSeq: p.cambioSeq,
    borradoEn: iso(p.borradoEn),
  };
}

export function citaDto(c: Cita, rol: Rol) {
  const g = esGestor(rol);
  return {
    id: c.id,
    pacienteId: c.pacienteId,
    doctorId: c.doctorId,
    sillonId: c.sillonId,
    inicio: iso(c.inicio),
    fin: iso(c.fin),
    duracionMin: c.duracionMin,
    motivo: c.motivo,
    estado: c.estado,
    estadoCambiadoEn: iso(c.estadoCambiadoEn),
    estadoCambiadoPorId: c.estadoCambiadoPorId,
    canal: c.canal,
    creadoPorId: c.creadoPorId,
    esPrimeraCita: c.esPrimeraCita,
    registroTardio: c.registroTardio,
    fueraDeHorario: c.fueraDeHorario,
    sobrecupo: c.sobrecupo,
    sobrecupoMotivo: g ? c.sobrecupoMotivo : null,
    conflicto: c.conflicto,
    reprogramaciones: c.reprogramaciones,
    reprogramadaDesdeId: c.reprogramadaDesdeId,
    confirmacionRespuesta: c.confirmacionRespuesta,
    confirmacionMedio: c.confirmacionMedio,
    confirmacionEn: iso(c.confirmacionEn),
    confirmacionPorId: c.confirmacionPorId,
    confirmacionJustificacion: c.confirmacionJustificacion,
    canceladaPor: c.canceladaPor,
    motivoCancelacionId: c.motivoCancelacionId,
    motivoCancelacionTexto: c.motivoCancelacionTexto,
    anticipacionHoras: c.anticipacionHoras,
    canceladaEn: iso(c.canceladaEn),
    noAsistioJustificacion: c.noAsistioJustificacion,
    correccionMotivo: g ? c.correccionMotivo : null,
    avisoEstado: c.avisoEstado,
    avisoMotivo: c.avisoMotivo,
    avisoMedio: c.avisoMedio,
    avisoEn: iso(c.avisoEn),
    avisoPorId: c.avisoPorId,
    avisoSinConsentimientoWhatsapp: c.avisoSinConsentimientoWhatsapp,
    creadoEn: iso(c.creadoEn),
    actualizadoEn: iso(c.actualizadoEn),
    version: c.version,
    cambioSeq: c.cambioSeq,
    borradoEn: iso(c.borradoEn),
  };
}

export function cargoDto(c: Cargo, rol: Rol) {
  const g = esGestor(rol);
  return {
    id: c.id,
    pacienteId: c.pacienteId,
    citaId: c.citaId,
    tipo: c.tipo,
    origen: c.origen,
    montoSugerido: decimalATexto(c.montoSugerido),
    monto: decimalATexto(c.monto),
    estado: c.estado,
    ajusteMotivo: g ? c.ajusteMotivo : null,
    exoneradoMotivo: g ? c.exoneradoMotivo : null,
    exoneradoPorId: c.exoneradoPorId,
    exoneradoEn: iso(c.exoneradoEn),
    anuladoMotivo: g ? c.anuladoMotivo : null,
    anuladoEn: iso(c.anuladoEn),
    generadoPorId: c.generadoPorId,
    creadoEn: iso(c.creadoEn),
    actualizadoEn: iso(c.actualizadoEn),
    version: c.version,
    cambioSeq: c.cambioSeq,
    borradoEn: iso(c.borradoEn),
  };
}

export function pagoDto(p: Pago, rol: Rol) {
  return {
    id: p.id,
    cargoId: p.cargoId,
    pacienteId: p.pacienteId,
    monto: decimalATexto(p.monto),
    pagadoEn: iso(p.pagadoEn),
    medio: p.medio,
    referencia: p.referencia,
    comprobanteArchivoId: p.comprobanteArchivoId,
    registradoPorId: p.registradoPorId,
    anuladoEn: iso(p.anuladoEn),
    anuladoMotivo: esGestor(rol) ? p.anuladoMotivo : null,
    anuladoPorId: p.anuladoPorId,
    creadoEn: iso(p.creadoEn),
    actualizadoEn: iso(p.actualizadoEn),
    version: p.version,
    cambioSeq: p.cambioSeq,
    borradoEn: iso(p.borradoEn),
  };
}

export const bloqueoDto = (b: Bloqueo) => ({
  id: b.id,
  doctorId: b.doctorId,
  inicio: iso(b.inicio),
  fin: iso(b.fin),
  tipo: b.tipo,
  motivoTexto: b.motivoTexto,
  origen: b.origen,
  conflicto: b.conflicto,
  creadoPorId: b.creadoPorId,
  creadoEn: iso(b.creadoEn),
  actualizadoEn: iso(b.actualizadoEn),
  version: b.version,
  cambioSeq: b.cambioSeq,
  borradoEn: iso(b.borradoEn),
});

export const sillonDto = (s: Sillon) => ({
  id: s.id,
  nombre: s.nombre,
  activo: s.activo,
  version: s.version,
  cambioSeq: s.cambioSeq,
  borradoEn: iso(s.borradoEn),
});

export const catalogoDto = (e: CatalogoEntrada) => ({
  id: e.id,
  catalogo: e.catalogo,
  codigo: e.codigo,
  nombre: e.nombre,
  orden: e.orden,
  activo: e.activo,
  pideTexto: e.pideTexto,
  version: e.version,
  cambioSeq: e.cambioSeq,
  borradoEn: iso(e.borradoEn),
});

export const horarioDto = (h: HorarioAtencion) => ({
  id: h.id,
  doctorId: h.doctorId,
  dias: h.dias,
  version: h.version,
  cambioSeq: h.cambioSeq,
  borradoEn: iso(h.borradoEn),
});

export const clinicaDto = (c: {
  zonaHoraria: string;
  montoAnticipo: { toString(): string };
  montoCancelacion: { toString(): string };
  horarioProvisional: boolean;
  version: number;
}) => ({
  zonaHoraria: c.zonaHoraria,
  montoAnticipo: decimalATexto(c.montoAnticipo),
  montoCancelacion: decimalATexto(c.montoCancelacion),
  horarioProvisional: c.horarioProvisional,
  version: c.version,
});

export const usuarioDto = (u: {
  id: string;
  nombre: string;
  rol: Rol;
  borradoEn: Date | null;
  version: number;
  cambioSeq: number;
}) => ({
  id: u.id,
  nombre: u.nombre,
  rol: u.rol,
  activo: u.borradoEn === null,
  version: u.version,
  cambioSeq: u.cambioSeq,
});
