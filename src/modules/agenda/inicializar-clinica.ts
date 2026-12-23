import { Prisma } from '../../generated/prisma/client';

/** Catálogos base (P15, P18) con códigos fijos: los reportes agrupan por código. */
export const CATALOGOS_BASE: Record<
  'ORIGEN_PACIENTE' | 'MOTIVO_CANCELACION' | 'MOTIVO_RECHAZO_PLAN',
  [string, string, boolean][]
> = {
  ORIGEN_PACIENTE: [
    ['RECOMENDACION', 'Recomendación de paciente', false],
    ['FACEBOOK', 'Facebook', false],
    ['INSTAGRAM', 'Instagram', false],
    ['TIKTOK', 'TikTok', false],
    ['GOOGLE_MAPS', 'Google/Maps', false],
    ['ROTULO', 'Rótulo/pasaba por aquí', false],
    ['CAMPANA', 'Campaña', false],
    ['OTRO', 'Otro', true],
  ],
  MOTIVO_CANCELACION: [
    ['ENFERMEDAD', 'Enfermedad', false],
    ['TRABAJO', 'Trabajo', false],
    ['ECONOMICO', 'Económico', false],
    ['OLVIDO', 'Olvido', false],
    ['TRANSPORTE', 'Transporte', false],
    ['CLIMA_FUERZA_MAYOR', 'Clima/fuerza mayor', false],
    ['OTRO', 'Otro', true],
  ],
  // Lanzamiento (PT-09): motivos de rechazo de un plan; solo en línea, no viaja al móvil.
  MOTIVO_RECHAZO_PLAN: [
    ['PRECIO', 'Precio', false],
    ['LO_PENSARA', 'Lo pensará', false],
    ['SEGUNDA_OPINION', 'Segunda opinión', false],
    ['OTRO', 'Otro', true],
  ],
};

/** Horario provisional editable (AG-76): L–V 08:00–17:00, pausa 12:00–13:00; sábado y domingo cerrados. */
export const HORARIO_PROVISIONAL = [1, 2, 3, 4, 5]
  .map((dia) => ({
    dia,
    abierto: true,
    apertura: 480,
    cierre: 1020,
    pausaInicio: 720,
    pausaFin: 780,
  }))
  .concat([6, 7].map((dia) => ({ dia, abierto: false }) as never));

/**
 * Siembra la agenda de una clínica nueva (horario provisional y catálogos base). Idempotente.
 * Las clínicas que ya existían las siembra la migración `agenda`. La fila de `sync_contador` la
 * crea un trigger al insertar la clínica.
 */
export async function inicializarAgendaClinica(
  tx: Prisma.TransactionClient,
  clinicaId: string,
) {
  await tx.$queryRaw`SELECT id FROM clinicas WHERE id = ${clinicaId}::uuid FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT valor FROM sync_contador WHERE "clinicaId" = ${clinicaId}::uuid FOR NO KEY UPDATE`;
  if (
    (await tx.horarioAtencion.count({
      where: { clinicaId, doctorId: null, borradoEn: null },
    })) === 0
  ) {
    await tx.horarioAtencion.create({
      data: {
        clinicaId,
        dias: HORARIO_PROVISIONAL,
      },
    });
  }
  for (const [catalogo, entradas] of Object.entries(CATALOGOS_BASE)) {
    const tipo = catalogo as keyof typeof CATALOGOS_BASE;
    for (const [i, [codigo, nombre, pideTexto]] of entradas.entries()) {
      await tx.catalogoEntrada.upsert({
        where: {
          clinicaId_catalogo_codigo: { clinicaId, catalogo: tipo, codigo },
        },
        create: {
          clinicaId,
          catalogo: tipo,
          codigo,
          nombre,
          orden: (i + 1) * 10,
          pideTexto,
        },
        update: {},
      });
    }
  }
}
