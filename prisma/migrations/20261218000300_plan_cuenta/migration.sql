-- Lanzamiento B0 (4/5) plan_cuenta: catálogo de tratamientos, planes y líneas, cargos TRATAMIENTO/RESERVA, abonos
-- (pagos sin cargo). ADITIVA; `pagos.cargoId DROP NOT NULL` es una relajación sin pérdida.
-- Rollback manual: prisma/rollback/20261218000300_plan_cuenta.down.sql.

-- CreateEnum
CREATE TYPE "EstadoPlan" AS ENUM ('PROPUESTO', 'ACEPTADO', 'RECHAZADO', 'VENCIDO', 'COMPLETADO');

-- CreateEnum
CREATE TYPE "EstadoLinea" AS ENUM ('PENDIENTE', 'REALIZADA', 'QUITADA');

-- AlterTable
ALTER TABLE "cargos" ADD COLUMN     "aplicadoComoAbonoEn" TIMESTAMP(3),
ADD COLUMN     "planLineaId" UUID;

-- AlterTable
ALTER TABLE "pagos" ALTER COLUMN "cargoId" DROP NOT NULL;

-- CreateTable
CREATE TABLE "catalogo_tratamientos" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "nombre" VARCHAR(80) NOT NULL,
    "precioSugerido" DECIMAL(10,2) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "catalogo_tratamientos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "planes_tratamiento" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "doctorTratanteId" UUID NOT NULL,
    "estado" "EstadoPlan" NOT NULL DEFAULT 'PROPUESTO',
    "aceptadoEn" TIMESTAMP(3),
    "aceptadoPorId" UUID,
    "aceptadoMedio" "MedioContacto",
    "rechazoMotivoId" UUID,
    "rechazoMotivoTexto" VARCHAR(200),
    "vencidoEn" TIMESTAMP(3),
    "reactivadoEn" TIMESTAMP(3),
    "reactivadoPorId" UUID,
    "creadoPorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "planes_tratamiento_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "planes_lineas" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "catalogoId" UUID NOT NULL,
    "nombre" VARCHAR(80) NOT NULL,
    "piezas" SMALLINT[],
    "fechaProgramada" DATE,
    "precio" DECIMAL(10,2) NOT NULL,
    "descuento" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "montoCobrar" DECIMAL(10,2) NOT NULL,
    "precioMotivo" VARCHAR(200),
    "estado" "EstadoLinea" NOT NULL DEFAULT 'PENDIENTE',
    "realizadaEn" DATE,
    "realizadaPorId" UUID,
    "quitadaMotivo" VARCHAR(200),
    "orden" INTEGER NOT NULL DEFAULT 0,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "planes_lineas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "planes_versiones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "autorId" UUID,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "planes_versiones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "catalogo_tratamientos_id_clinicaId_key" ON "catalogo_tratamientos"("id", "clinicaId");

-- CreateIndex
CREATE INDEX "planes_tratamiento_clinicaId_pacienteId_estado_idx" ON "planes_tratamiento"("clinicaId", "pacienteId", "estado");

-- CreateIndex
CREATE INDEX "planes_tratamiento_estado_clinicaId_idx" ON "planes_tratamiento"("estado", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "planes_tratamiento_id_clinicaId_key" ON "planes_tratamiento"("id", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "plan_activo_unico" ON "planes_tratamiento"("pacienteId", "doctorTratanteId") WHERE (("estado" = 'PROPUESTO' OR "estado" = 'ACEPTADO') AND "borradoEn" IS NULL);

-- CreateIndex
CREATE INDEX "planes_lineas_clinicaId_planId_idx" ON "planes_lineas"("clinicaId", "planId");

-- CreateIndex
CREATE UNIQUE INDEX "planes_lineas_id_clinicaId_key" ON "planes_lineas"("id", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "planes_versiones_planId_version_key" ON "planes_versiones"("planId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "reserva_unica_por_cita" ON "cargos"("citaId") WHERE ("tipo" = 'RESERVA' AND "estado" <> 'ANULADO' AND "estado" <> 'RETENIDO' AND "borradoEn" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "cargo_unico_por_linea" ON "cargos"("planLineaId") WHERE ("estado" <> 'ANULADO' AND "borradoEn" IS NULL);

-- AddForeignKey
ALTER TABLE "cargos" ADD CONSTRAINT "cargos_planLineaId_clinicaId_fkey" FOREIGN KEY ("planLineaId", "clinicaId") REFERENCES "planes_lineas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_comprobanteArchivoId_clinicaId_fkey" FOREIGN KEY ("comprobanteArchivoId", "clinicaId") REFERENCES "archivos"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "planes_tratamiento" ADD CONSTRAINT "planes_tratamiento_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "planes_tratamiento" ADD CONSTRAINT "planes_tratamiento_doctorTratanteId_clinicaId_fkey" FOREIGN KEY ("doctorTratanteId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "planes_tratamiento" ADD CONSTRAINT "planes_tratamiento_rechazoMotivoId_clinicaId_fkey" FOREIGN KEY ("rechazoMotivoId", "clinicaId") REFERENCES "catalogo_entradas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "planes_lineas" ADD CONSTRAINT "planes_lineas_planId_clinicaId_fkey" FOREIGN KEY ("planId", "clinicaId") REFERENCES "planes_tratamiento"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "planes_lineas" ADD CONSTRAINT "planes_lineas_catalogoId_clinicaId_fkey" FOREIGN KEY ("catalogoId", "clinicaId") REFERENCES "catalogo_tratamientos"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "planes_versiones" ADD CONSTRAINT "planes_versiones_planId_clinicaId_fkey" FOREIGN KEY ("planId", "clinicaId") REFERENCES "planes_tratamiento"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================================
-- SQL MANUAL: CHECK, únicos por expresión, solo-inserción y siembra.
-- Los valores nuevos de enum (TRATAMIENTO, RESERVA, ...) los creó la migración anterior (plan_enums).
-- =====================================================================================

CREATE UNIQUE INDEX catalogo_tratamientos_nombre_unico ON catalogo_tratamientos ("clinicaId", lower("nombre"));
ALTER TABLE catalogo_tratamientos ADD CONSTRAINT catalogo_tratamientos_ck CHECK ("precioSugerido" >= 0 AND length(trim("nombre")) > 0);

-- Plan: coherencia del estado con sus datos.
ALTER TABLE planes_tratamiento ADD CONSTRAINT planes_medio_ck CHECK ("aceptadoMedio" IS NULL OR "aceptadoMedio" IN ('EN_PERSONA', 'LLAMADA'));
ALTER TABLE planes_tratamiento ADD CONSTRAINT planes_aceptado_ck CHECK ("estado" <> 'ACEPTADO' OR ("aceptadoEn" IS NOT NULL AND "aceptadoMedio" IS NOT NULL));
ALTER TABLE planes_tratamiento ADD CONSTRAINT planes_rechazo_ck CHECK ("estado" <> 'RECHAZADO' OR "rechazoMotivoId" IS NOT NULL);
ALTER TABLE planes_tratamiento ADD CONSTRAINT planes_vencido_ck CHECK ("estado" <> 'VENCIDO' OR "vencidoEn" IS NOT NULL);

-- Líneas: dinero coherente (RN-PT-01/02) y estado consistente.
ALTER TABLE planes_lineas ADD CONSTRAINT planes_lineas_dinero_ck CHECK (
  "precio" >= 0 AND "descuento" >= 0 AND "descuento" <= "precio" AND "montoCobrar" = "precio" - "descuento");
ALTER TABLE planes_lineas ADD CONSTRAINT planes_lineas_descuento_motivo_ck CHECK ("descuento" = 0 OR "precioMotivo" IS NOT NULL);
ALTER TABLE planes_lineas ADD CONSTRAINT planes_lineas_estado_ck CHECK (
  (("estado" = 'REALIZADA') = ("realizadaEn" IS NOT NULL))
  AND ("estado" <> 'QUITADA' OR "quitadaMotivo" IS NOT NULL));
ALTER TABLE planes_lineas ADD CONSTRAINT planes_lineas_piezas_ck CHECK ("piezas" <@ ARRAY[
  11,12,13,14,15,16,17,18, 21,22,23,24,25,26,27,28, 31,32,33,34,35,36,37,38, 41,42,43,44,45,46,47,48,
  51,52,53,54,55, 61,62,63,64,65, 71,72,73,74,75, 81,82,83,84,85]::smallint[]);

-- Versiones del plan: solo inserción (la función solo_insercion nació en historia_clinica).
CREATE TRIGGER planes_versiones_inmutable BEFORE UPDATE OR DELETE ON planes_versiones
  FOR EACH ROW EXECUTE FUNCTION solo_insercion();
CREATE TRIGGER planes_versiones_no_truncate BEFORE TRUNCATE ON planes_versiones
  FOR EACH STATEMENT EXECUTE FUNCTION solo_insercion();

-- Cargos: TRATAMIENTO <-> línea de plan; RESERVA <-> RESERVA_PORTAL; el abono por aplicación solo en ANTICIPO/RESERVA.
-- (las filas existentes son ANTICIPO/CANCELACION con planLineaId NULL: cumplen todo)
ALTER TABLE cargos ADD CONSTRAINT cargos_tratamiento_ck CHECK (
  (("tipo" = 'TRATAMIENTO') = ("planLineaId" IS NOT NULL))
  AND (("tipo" = 'TRATAMIENTO') = ("origen" = 'PLAN_TRATAMIENTO'))
  AND (("tipo" = 'RESERVA') = ("origen" = 'RESERVA_PORTAL')));
ALTER TABLE cargos ADD CONSTRAINT cargos_abono_aplicado_ck CHECK ("aplicadoComoAbonoEn" IS NULL OR "tipo" IN ('ANTICIPO', 'RESERVA'));

-- Siembra del catálogo base de motivos de rechazo (PT-09) en las clínicas existentes.
-- Las clínicas nuevas las siembra `inicializarAgendaClinica`.
-- OJO sincronización: el trigger asigna `cambioSeq` a estas filas; el pull del móvil debe filtrar este catálogo (ver docs/api/lanzamiento.md).
INSERT INTO catalogo_entradas (id, "clinicaId", catalogo, codigo, nombre, orden, "pideTexto", "actualizadoEn")
SELECT gen_random_uuid(), c.id, 'MOTIVO_RECHAZO_PLAN'::"TipoCatalogo", v.codigo, v.nombre, v.orden, v.pide, now()
FROM clinicas c CROSS JOIN (VALUES
  ('PRECIO', 'Precio', 10, false),
  ('LO_PENSARA', 'Lo pensará', 20, false),
  ('SEGUNDA_OPINION', 'Segunda opinión', 30, false),
  ('OTRO', 'Otro', 40, true)
) AS v(codigo, nombre, orden, pide);
