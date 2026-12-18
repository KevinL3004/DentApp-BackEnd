-- Rollback manual de 20261218000300_plan_cuenta (NO lo aplica Prisma).
-- DESTRUCTIVO: borra planes, líneas, versiones, catálogo de tratamientos y los cargos TRATAMIENTO/RESERVA y abonos.
-- Exige respaldo previo y autorización. Falla a propósito si existen cargos TRATAMIENTO, RESERVA o abonos (cargoId NULL):
-- en ese caso hay que decidir qué hacer con esos datos reales antes de revertir.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM cargos WHERE "tipo" IN ('TRATAMIENTO', 'RESERVA'))
     OR EXISTS (SELECT 1 FROM pagos WHERE "cargoId" IS NULL) THEN
    RAISE EXCEPTION 'Hay cargos TRATAMIENTO/RESERVA o abonos: no se puede revertir sin decidir su destino';
  END IF;
END $$;
DELETE FROM catalogo_entradas WHERE catalogo = 'MOTIVO_RECHAZO_PLAN';
ALTER TABLE cargos DROP CONSTRAINT cargos_tratamiento_ck, DROP CONSTRAINT cargos_abono_aplicado_ck;
DROP INDEX reserva_unica_por_cita;
DROP INDEX cargo_unico_por_linea;
ALTER TABLE cargos DROP CONSTRAINT "cargos_planLineaId_clinicaId_fkey";
ALTER TABLE cargos DROP COLUMN "planLineaId", DROP COLUMN "aplicadoComoAbonoEn";
ALTER TABLE pagos ALTER COLUMN "cargoId" SET NOT NULL;
DROP TABLE planes_versiones;
DROP TABLE planes_lineas;
DROP TABLE planes_tratamiento;
DROP TABLE catalogo_tratamientos;
DROP TYPE "EstadoPlan";
DROP TYPE "EstadoLinea";
COMMIT;
-- Nota: los valores de enum de 20261218000200_plan_enums no se pueden quitar (PostgreSQL no admite DROP VALUE); son inofensivos.
