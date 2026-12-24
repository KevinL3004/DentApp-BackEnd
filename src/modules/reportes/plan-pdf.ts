import PDFDocument from 'pdfkit';
import type { PlanDto } from '../plan-tratamiento/plan-mapeo';

export interface DatosPdfPlan {
  clinica: {
    nombre: string;
    direccion: string | null;
    telefono: string | null;
  };
  logo?: Buffer;
  paciente: string;
  emisor: string;
  firma?: Buffer;
  emitidoEn: string; // texto ya formateado en la zona de la clínica
  plan: PlanDto;
}

const TINTA = '#1f2933';
const SUAVE = '#616e7c';
const LINEA = '#cbd2d9';
const ACENTO = '#0b6e99';
const M = 40;
const ANCHO = 595.28 - M * 2;
const COLS: [string, number, 'left' | 'right'][] = [
  ['Tratamiento', 150, 'left'],
  ['Piezas', 55, 'left'],
  ['Programada', 65, 'left'],
  ['Precio', 60, 'right'],
  ['Desc.', 55, 'right'],
  ['A cobrar', 65, 'right'],
  ['Estado', 65, 'left'],
];
const ESTADO_LINEA: Record<string, string> = {
  PENDIENTE: 'Pendiente',
  REALIZADA: 'Realizada',
};
const ESTADO_PLAN: Record<string, string> = {
  PROPUESTO: 'Propuesto',
  ACEPTADO: 'Aceptado',
  RECHAZADO: 'Rechazado',
  VENCIDO: 'Vencido',
  COMPLETADO: 'Completado',
};
const q = (t: string) =>
  `Q ${Number(t).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fecha = (iso: string | null) => (iso ? iso.slice(0, 10) : '—');

/** PDF del plan (PT-17): tema claro, sin historia clínica ni notas; se genera en memoria. */
export function generarPdfPlan(d: DatosPdfPlan): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: M,
      bufferPages: true,
      info: { Title: 'Plan de tratamiento', Producer: 'DentApp' },
    });
    const trozos: Buffer[] = [];
    doc.on('data', (t: Buffer) => trozos.push(t));
    doc.on('end', () => resolve(Buffer.concat(trozos)));
    doc.on('error', reject);
    try {
      dibujar(doc, d);
      const n = doc.bufferedPageRange().count;
      for (let i = 0; i < n; i++) {
        doc.switchToPage(i);
        doc
          .font('Helvetica')
          .fontSize(8)
          .fillColor(SUAVE)
          .text(`Página ${i + 1} de ${n}`, M, 842 - 30, {
            width: ANCHO,
            align: 'right',
            lineBreak: false,
          });
      }
      doc.end();
    } catch (e) {
      reject(e instanceof Error ? e : new Error('pdf'));
    }
  });
}

function dibujar(doc: PDFKit.PDFDocument, d: DatosPdfPlan) {
  const { plan } = d;
  // Encabezado: logo (si hay) y datos de la clínica
  let x = M;
  if (d.logo) {
    try {
      doc.image(d.logo, M, M, { fit: [60, 60] });
      x = M + 72;
    } catch {
      // logo ilegible: el PDF sigue sin él
    }
  }
  doc
    .font('Helvetica-Bold')
    .fontSize(16)
    .fillColor(TINTA)
    .text(d.clinica.nombre, x, M, { width: ANCHO - (x - M) });
  doc.font('Helvetica').fontSize(9).fillColor(SUAVE);
  if (d.clinica.direccion)
    doc.text(d.clinica.direccion, x, doc.y, { width: ANCHO - (x - M) });
  if (d.clinica.telefono) doc.text(`Tel. ${d.clinica.telefono}`, x, doc.y);
  doc.y = Math.max(doc.y, M + 64) + 10;
  doc
    .moveTo(M, doc.y)
    .lineTo(M + ANCHO, doc.y)
    .strokeColor(ACENTO)
    .lineWidth(1.5)
    .stroke();
  doc.y += 12;

  doc
    .font('Helvetica-Bold')
    .fontSize(14)
    .fillColor(ACENTO)
    .text('Plan de tratamiento', M, doc.y);
  doc.moveDown(0.4);
  const par = (k: string, v: string) => {
    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor(TINTA)
      .text(`${k}: `, M, doc.y, { continued: true });
    doc.font('Helvetica').text(v);
  };
  par('Paciente', d.paciente);
  par(
    'Doctor tratante',
    plan.doctorTratante.nombre +
      (plan.doctorTratante.colegiado
        ? ` (colegiado ${plan.doctorTratante.colegiado})`
        : ''),
  );
  par('Estado', ESTADO_PLAN[plan.estado] ?? plan.estado);
  par('Fecha de emisión', d.emitidoEn);
  par(
    'Vigencia',
    plan.venceEn
      ? `hasta el ${fecha(plan.venceEn)} (6 meses)`
      : 'sin vencimiento pendiente',
  );
  doc.moveDown(0.8);

  // Tabla de líneas (las quitadas no se muestran)
  const encabezado = () => {
    let cx = M;
    const y = doc.y;
    doc.rect(M, y - 3, ANCHO, 16).fill('#eef2f6');
    doc.fillColor(TINTA).font('Helvetica-Bold').fontSize(8);
    for (const [t, w, al] of COLS) {
      doc.text(t, cx + 2, y, { width: w - 4, align: al, lineBreak: false });
      cx += w;
    }
    doc.y = y + 16;
  };
  encabezado();
  for (const l of plan.lineas.filter((l) => l.estado !== 'QUITADA')) {
    if (doc.y > 842 - 150) {
      doc.addPage();
      doc.y = M;
      encabezado();
    }
    const y = doc.y;
    const celdas = [
      l.nombre,
      l.piezas.join(', '),
      fecha(l.fechaProgramada),
      q(l.precio),
      q(l.descuento),
      q(l.montoCobrar),
      ESTADO_LINEA[l.estado] ?? l.estado,
    ];
    doc.font('Helvetica').fontSize(8).fillColor(TINTA);
    let cx = M;
    let alto = 12;
    celdas.forEach((t, i) => {
      const [, w, al] = COLS[i];
      alto = Math.max(alto, doc.heightOfString(t, { width: w - 4 }) + 4);
      doc.text(t, cx + 2, y, { width: w - 4, align: al });
      cx += w;
    });
    doc.y = y + alto;
    doc
      .moveTo(M, doc.y)
      .lineTo(M + ANCHO, doc.y)
      .strokeColor(LINEA)
      .lineWidth(0.5)
      .stroke();
    doc.y += 2;
  }

  // Totales
  if (doc.y > 842 - 230) {
    doc.addPage();
    doc.y = M;
  }
  doc.moveDown(1);
  const t = plan.totales;
  const filas: [string, string][] = [
    ['Total', t.total],
    ['Descuento', t.descuento],
    ['Realizado', t.realizado],
    ['Pendiente por realizar', t.pendientePorRealizar],
    ['Pagado', t.pagado],
    ['Saldo', t.saldo],
  ];
  for (const [k, v] of filas) {
    const y = doc.y;
    const fuerte = k === 'Saldo';
    doc
      .font(fuerte ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(fuerte ? 10 : 9)
      .fillColor(TINTA);
    doc.text(k, M + ANCHO - 230, y, { width: 130, lineBreak: false });
    doc.text(q(v), M + ANCHO - 100, y, {
      width: 100,
      align: 'right',
      lineBreak: false,
    });
    doc.y = y + 14;
  }

  // Firma de quien emite
  if (doc.y > 842 - 150) {
    doc.addPage();
    doc.y = M;
  }
  doc.y += 24;
  const yf = doc.y;
  if (d.firma) {
    try {
      doc.image(d.firma, M, yf, { fit: [140, 50] });
    } catch {
      // firma ilegible: queda la línea
    }
  }
  doc
    .moveTo(M, yf + 54)
    .lineTo(M + 180, yf + 54)
    .strokeColor(TINTA)
    .lineWidth(0.7)
    .stroke();
  doc
    .font('Helvetica')
    .fontSize(8)
    .fillColor(SUAVE)
    .text(`Emite: ${d.emisor}`, M, yf + 58, { width: 260 });
}
