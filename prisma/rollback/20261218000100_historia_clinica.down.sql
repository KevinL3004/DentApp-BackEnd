-- Rollback manual de 20261218000100_historia_clinica (NO lo aplica Prisma).
-- DESTRUCTIVO: borra historias, versiones, notas y adendas. Exige respaldo previo y autorización.
-- Los triggers de solo-inserción bloquean DROP de filas, pero DROP TABLE las elimina junto con sus triggers.
BEGIN;
DROP TABLE notas_adendas;
DROP TABLE notas_versiones;
DROP TABLE notas_evolucion;
DROP TABLE historias_versiones;
DROP TABLE historias_clinicas;
DROP FUNCTION adenda_solo_visibilidad();
DROP FUNCTION solo_insercion();
DROP INDEX IF EXISTS "auditoria_cuentaPacienteId_creadoEn_idx";
ALTER TABLE auditoria DROP COLUMN "cuentaPacienteId";
DROP TYPE "VisibilidadNota";
COMMIT;
