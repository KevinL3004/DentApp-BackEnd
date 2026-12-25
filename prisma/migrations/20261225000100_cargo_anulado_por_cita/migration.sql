-- Aditiva: marca estructural de «anulado por perderse la cita» (antes se comparaba el texto del motivo).
ALTER TABLE "cargos" ADD COLUMN "anuladoPorCita" BOOLEAN NOT NULL DEFAULT false;
