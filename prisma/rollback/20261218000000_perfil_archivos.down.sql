-- Rollback manual de 20261218000000_perfil_archivos (NO lo aplica Prisma; ver docs/runbook-lanzamiento.md).
-- DESTRUCTIVO: borra los datos de perfil (DPI, correo, ocupación, tutores, metadatos de archivos). Exige respaldo previo.
-- Los objetos en R2 no se borran con este script.
BEGIN;
ALTER TABLE pacientes DROP CONSTRAINT IF EXISTS "pacientes_fotoArchivoId_clinicaId_fkey";
DROP TRIGGER IF EXISTS clinicas_logo_coherente ON clinicas;
DROP FUNCTION IF EXISTS clinicas_logo_coherente();
ALTER TABLE clinicas DROP CONSTRAINT IF EXISTS "clinicas_logoArchivoId_fkey";
ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS "usuarios_firmaArchivoId_clinicaId_fkey";
DROP INDEX IF EXISTS paciente_dpi_unico;
ALTER TABLE pacientes DROP CONSTRAINT IF EXISTS pacientes_dpi_ck;
ALTER TABLE pacientes DROP COLUMN "dpiHmac", DROP COLUMN "dpiCifrado", DROP COLUMN "dpiFinal", DROP COLUMN "correo",
  DROP COLUMN "ocupacion", DROP COLUMN "estadoCivil", DROP COLUMN "municipioCodigo", DROP COLUMN "fotoArchivoId";
ALTER TABLE clinicas DROP CONSTRAINT IF EXISTS clinicas_portal_slug_ck, DROP CONSTRAINT IF EXISTS clinicas_portal_activo_ck,
  DROP CONSTRAINT IF EXISTS clinicas_monto_reserva_ck, DROP CONSTRAINT IF EXISTS clinicas_portal_anticipacion_ck;
DROP INDEX IF EXISTS "clinicas_portalSlug_key";
ALTER TABLE clinicas DROP COLUMN "portalActivo", DROP COLUMN "portalSlug", DROP COLUMN "portalMediosPago",
  DROP COLUMN "portalTelefono", DROP COLUMN "montoReserva", DROP COLUMN "portalAnticipacionMinHoras", DROP COLUMN "logoArchivoId";
ALTER TABLE usuarios DROP COLUMN "firmaArchivoId";
DROP TABLE tutores_paciente;
DROP TABLE archivos;
DROP TYPE "EstadoCivil";
DROP TYPE "Parentesco";
DROP TYPE "PropositoArchivo";
DROP TYPE "EstadoArchivo";
COMMIT;
