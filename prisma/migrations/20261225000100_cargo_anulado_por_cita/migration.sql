-- Aditiva: marca estructural de «anulado por perderse la cita» (antes se comparaba el texto del motivo).
ALTER TABLE "cargos" ADD COLUMN "anuladoPorCita" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: hasta ahora la anulación por perderse la cita se reconocía por el motivo fijo del sistema.
-- Solo ANTICIPO/RESERVA (los únicos que `restaurarAnticipoRetenido` restaura).
UPDATE "cargos" SET "anuladoPorCita" = true
WHERE "estado" = 'ANULADO'
  AND "anuladoMotivo" = 'Cita cancelada'
  AND "tipo" IN ('ANTICIPO', 'RESERVA');
