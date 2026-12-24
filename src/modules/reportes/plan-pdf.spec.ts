import { generarPdfPlan, type DatosPdfPlan } from './plan-pdf';
import type { PlanDto } from '../plan-tratamiento/plan-mapeo';

const linea = (i: number): PlanDto['lineas'][number] => ({
  id: `l${i}`,
  catalogoId: 'c',
  nombre: `Tratamiento número ${i} con ñ y tildes áéíóú`,
  piezas: [11, 12],
  fechaProgramada: '2027-01-10',
  precio: '150.00',
  descuento: '10.00',
  montoCobrar: '140.00',
  precioMotivo: null,
  estado: i % 2 ? 'PENDIENTE' : 'REALIZADA',
  realizadaEn: null,
  realizadaPorId: null,
  quitadaMotivo: null,
  orden: i,
  cargoId: null,
  version: 1,
});

const datos = (n: number): DatosPdfPlan => ({
  clinica: {
    nombre: 'Clínica Dental',
    direccion: 'Totonicapán',
    telefono: '+50222223333',
  },
  paciente: 'Ana Pérez',
  emisor: 'Asistente Uno',
  emitidoEn: '23 de diciembre de 2026',
  plan: {
    id: 'p',
    pacienteId: 'x',
    estado: 'ACEPTADO',
    version: 3,
    doctorTratante: { id: 'd', nombre: 'Dr. Gómez', colegiado: '1234' },
    creadoEn: '2026-12-01T00:00:00.000Z',
    aceptadoEn: null,
    aceptadoMedio: null,
    aceptadoPorId: null,
    rechazoMotivoId: null,
    rechazoMotivoTexto: null,
    vencidoEn: null,
    reactivadoEn: null,
    venceEn: '2027-06-01T00:00:00.000Z',
    lineas: Array.from({ length: n }, (_, i) => linea(i + 1)),
    totales: {
      total: '1500.00',
      descuento: '100.00',
      realizado: '700.00',
      pendientePorRealizar: '700.00',
      pagado: '200.00',
      saldo: '500.00',
    },
  },
});

describe('generarPdfPlan', () => {
  it('genera un PDF válido con pocas líneas', async () => {
    const b = await generarPdfPlan(datos(3));
    expect(b.subarray(0, 5).toString()).toBe('%PDF-');
    expect(b.length).toBeGreaterThan(1000);
  });
  it('pagina cuando hay muchas líneas (más páginas que con pocas)', async () => {
    const cuenta = (b: Buffer) =>
      (b.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
    const poco = await generarPdfPlan(datos(3));
    const mucho = await generarPdfPlan(datos(80));
    expect(cuenta(mucho)).toBeGreaterThan(cuenta(poco));
  });
  it('un logo o firma ilegible no rompe el PDF', async () => {
    const b = await generarPdfPlan({
      ...datos(2),
      logo: Buffer.from('no es una imagen'),
      firma: Buffer.from('tampoco'),
    });
    expect(b.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
