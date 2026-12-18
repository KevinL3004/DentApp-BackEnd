-- Rollback manual de 20261218000400_portal (NO lo aplica Prisma).
-- DESTRUCTIVO: borra cuentas de pacientes, enlaces, solicitudes, sesiones, comprobantes y notificaciones del portal.
-- Exige respaldo previo y autorización. Falla a propósito si hay citas SOLICITADA (hay que resolverlas antes).
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM citas WHERE "estado" = 'SOLICITADA') THEN
    RAISE EXCEPTION 'Hay citas SOLICITADA: resolverlas antes de revertir';
  END IF;
END $$;
SET LOCAL lock_timeout = '10s';
LOCK TABLE citas IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE citas DROP CONSTRAINT citas_sin_solape_doctor;
ALTER TABLE citas DROP CONSTRAINT citas_sin_solape_sillon;
ALTER TABLE citas ADD CONSTRAINT citas_sin_solape_doctor EXCLUDE USING gist (
  "doctorId" WITH =, tsrange("inicio", "fin", '[)') WITH &&
) WHERE ("estado" IN ('AGENDADA','CONFIRMADA') AND "borradoEn" IS NULL AND NOT "sobrecupo" AND "conflicto" IS NULL);
ALTER TABLE citas ADD CONSTRAINT citas_sin_solape_sillon EXCLUDE USING gist (
  "sillonId" WITH =, tsrange("inicio", "fin", '[)') WITH &&
) WHERE ("sillonId" IS NOT NULL AND "estado" IN ('AGENDADA','CONFIRMADA') AND "borradoEn" IS NULL AND "conflicto" IS NULL);
DROP INDEX "citas_activas_inicio_idx";
CREATE INDEX "citas_activas_inicio_idx" ON "citas"("clinicaId", "inicio") WHERE (("estado" = 'AGENDADA' OR "estado" = 'CONFIRMADA') AND "borradoEn" IS NULL);
DROP TABLE notificaciones_paciente;
DROP TABLE comprobantes_portal;
DROP TABLE bloqueos_ip_portal;
DROP TABLE refresh_tokens_portal;
DROP TABLE sesiones_portal;
DROP TABLE solicitudes_borrado_portal;
DROP TABLE enlaces_portal;
DROP TABLE solicitudes_portal;
DROP TABLE cuentas_paciente;
DROP TYPE "RelacionPortal";
DROP TYPE "MetodoVerificacion";
DROP TYPE "MotivoRevocacionEnlace";
DROP TYPE "EstadoSolicitudPortal";
DROP TYPE "EstadoSolicitudBorrado";
DROP TYPE "EstadoComprobante";
DROP TYPE "MotivoRechazoComprobante";
DROP TYPE "TipoNotificacionPaciente";
COMMIT;
