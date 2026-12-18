-- Lanzamiento B0 (2/5) historia_clinica: historia clínica versionada, notas de evolución y adendas, columna de actor
-- paciente en la bitácora. ADITIVA. Rollback manual: prisma/rollback/20261218000100_historia_clinica.down.sql.

-- CreateEnum
CREATE TYPE "VisibilidadNota" AS ENUM ('EQUIPO', 'SOLO_DOCTORES', 'COMPARTIDA');

-- AlterTable
ALTER TABLE "auditoria" ADD COLUMN     "cuentaPacienteId" UUID;

-- CreateTable
CREATE TABLE "historias_clinicas" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "formularioVersion" INTEGER NOT NULL DEFAULT 1,
    "datos" JSONB NOT NULL,
    "alertas" JSONB NOT NULL DEFAULT '[]',
    "actualizadoPorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "historias_clinicas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "historias_versiones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "historiaId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "formularioVersion" INTEGER NOT NULL,
    "datos" JSONB NOT NULL,
    "alertas" JSONB NOT NULL,
    "autorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "historias_versiones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notas_evolucion" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "autorId" UUID NOT NULL,
    "fechaAtencion" DATE NOT NULL,
    "citaId" UUID,
    "piezas" SMALLINT[],
    "presionSistolica" SMALLINT,
    "presionDiastolica" SMALLINT,
    "pulso" SMALLINT,
    "comentario" VARCHAR(4000) NOT NULL,
    "visibilidad" "VisibilidadNota" NOT NULL DEFAULT 'EQUIPO',
    "compartidaEn" TIMESTAMP(3),
    "compartidaPorId" UUID,
    "editableHasta" TIMESTAMP(3) NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "notas_evolucion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notas_versiones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "notaId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "piezas" SMALLINT[],
    "comentario" VARCHAR(4000) NOT NULL,
    "visibilidad" "VisibilidadNota" NOT NULL,
    "autorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notas_versiones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notas_adendas" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "notaId" UUID NOT NULL,
    "autorId" UUID NOT NULL,
    "texto" VARCHAR(2000) NOT NULL,
    "visibilidad" "VisibilidadNota" NOT NULL DEFAULT 'EQUIPO',
    "compartidaEn" TIMESTAMP(3),
    "compartidaPorId" UUID,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notas_adendas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "historias_clinicas_pacienteId_clinicaId_key" ON "historias_clinicas"("pacienteId", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "historias_clinicas_id_clinicaId_key" ON "historias_clinicas"("id", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "historias_versiones_historiaId_version_key" ON "historias_versiones"("historiaId", "version");

-- CreateIndex
CREATE INDEX "notas_evolucion_clinicaId_pacienteId_fechaAtencion_idx" ON "notas_evolucion"("clinicaId", "pacienteId", "fechaAtencion" DESC);

-- CreateIndex
CREATE INDEX "notas_evolucion_piezas_idx" ON "notas_evolucion" USING GIN ("piezas");

-- CreateIndex
CREATE UNIQUE INDEX "notas_evolucion_id_clinicaId_key" ON "notas_evolucion"("id", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "notas_versiones_notaId_version_key" ON "notas_versiones"("notaId", "version");

-- CreateIndex
CREATE INDEX "notas_adendas_clinicaId_notaId_idx" ON "notas_adendas"("clinicaId", "notaId");

-- CreateIndex
CREATE UNIQUE INDEX "notas_adendas_id_clinicaId_key" ON "notas_adendas"("id", "clinicaId");

-- CreateIndex
CREATE INDEX "auditoria_cuentaPacienteId_creadoEn_idx" ON "auditoria"("cuentaPacienteId", "creadoEn");

-- AddForeignKey
ALTER TABLE "historias_clinicas" ADD CONSTRAINT "historias_clinicas_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "historias_versiones" ADD CONSTRAINT "historias_versiones_historiaId_clinicaId_fkey" FOREIGN KEY ("historiaId", "clinicaId") REFERENCES "historias_clinicas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notas_evolucion" ADD CONSTRAINT "notas_evolucion_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notas_evolucion" ADD CONSTRAINT "notas_evolucion_autorId_clinicaId_fkey" FOREIGN KEY ("autorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notas_evolucion" ADD CONSTRAINT "notas_evolucion_citaId_clinicaId_fkey" FOREIGN KEY ("citaId", "clinicaId") REFERENCES "citas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notas_versiones" ADD CONSTRAINT "notas_versiones_notaId_clinicaId_fkey" FOREIGN KEY ("notaId", "clinicaId") REFERENCES "notas_evolucion"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notas_adendas" ADD CONSTRAINT "notas_adendas_notaId_clinicaId_fkey" FOREIGN KEY ("notaId", "clinicaId") REFERENCES "notas_evolucion"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================================
-- SQL MANUAL: solo-inserción y CHECK (Prisma no los modela).
-- =====================================================================================

-- Tablas de versiones: solo inserción (como `auditoria`). La función se reutiliza en plan_cuenta.
CREATE FUNCTION solo_insercion() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION '% es solo de insercion', TG_TABLE_NAME; END $$;

CREATE TRIGGER historias_versiones_inmutable BEFORE UPDATE OR DELETE ON historias_versiones
  FOR EACH ROW EXECUTE FUNCTION solo_insercion();
CREATE TRIGGER historias_versiones_no_truncate BEFORE TRUNCATE ON historias_versiones
  FOR EACH STATEMENT EXECUTE FUNCTION solo_insercion();
CREATE TRIGGER notas_versiones_inmutable BEFORE UPDATE OR DELETE ON notas_versiones
  FOR EACH ROW EXECUTE FUNCTION solo_insercion();
CREATE TRIGGER notas_versiones_no_truncate BEFORE TRUNCATE ON notas_versiones
  FOR EACH STATEMENT EXECUTE FUNCTION solo_insercion();

-- Las notas nunca se borran (no hay endpoint DELETE; la base lo garantiza).
CREATE TRIGGER notas_evolucion_sin_borrado BEFORE DELETE ON notas_evolucion
  FOR EACH ROW EXECUTE FUNCTION solo_insercion();
CREATE TRIGGER notas_evolucion_no_truncate BEFORE TRUNCATE ON notas_evolucion
  FOR EACH STATEMENT EXECUTE FUNCTION solo_insercion();

-- Adendas: el texto y el autor no cambian nunca; solo se puede compartir o dejar de compartir.
CREATE FUNCTION adenda_solo_visibilidad() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'notas_adendas no admite borrado';
  END IF;
  IF (to_jsonb(NEW) - 'visibilidad' - 'compartidaEn' - 'compartidaPorId')
     IS DISTINCT FROM (to_jsonb(OLD) - 'visibilidad' - 'compartidaEn' - 'compartidaPorId') THEN
    RAISE EXCEPTION 'notas_adendas solo admite cambiar la visibilidad';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER notas_adendas_inmutable BEFORE UPDATE OR DELETE ON notas_adendas
  FOR EACH ROW EXECUTE FUNCTION adenda_solo_visibilidad();
CREATE TRIGGER notas_adendas_no_truncate BEFORE TRUNCATE ON notas_adendas
  FOR EACH STATEMENT EXECUTE FUNCTION solo_insercion();

-- Historia clínica.
ALTER TABLE historias_clinicas ADD CONSTRAINT historias_formulario_ck CHECK ("formularioVersion" >= 1);
ALTER TABLE historias_clinicas ADD CONSTRAINT historias_datos_ck CHECK (jsonb_typeof("datos") = 'object' AND jsonb_typeof("alertas") = 'array');
ALTER TABLE historias_versiones ADD CONSTRAINT historias_versiones_datos_ck CHECK (jsonb_typeof("datos") = 'object' AND jsonb_typeof("alertas") = 'array');

-- Notas: piezas FDI válidas (permanentes 11-48, temporales 51-85), signos vitales coherentes, texto no vacío.
ALTER TABLE notas_evolucion ADD CONSTRAINT notas_piezas_ck CHECK ("piezas" <@ ARRAY[
  11,12,13,14,15,16,17,18, 21,22,23,24,25,26,27,28, 31,32,33,34,35,36,37,38, 41,42,43,44,45,46,47,48,
  51,52,53,54,55, 61,62,63,64,65, 71,72,73,74,75, 81,82,83,84,85]::smallint[]);
ALTER TABLE notas_evolucion ADD CONSTRAINT notas_presion_ck CHECK (
  ("presionSistolica" IS NULL) = ("presionDiastolica" IS NULL)
  AND ("presionSistolica" IS NULL OR ("presionSistolica" BETWEEN 40 AND 300 AND "presionDiastolica" BETWEEN 20 AND 200 AND "presionSistolica" > "presionDiastolica")));
ALTER TABLE notas_evolucion ADD CONSTRAINT notas_pulso_ck CHECK ("pulso" IS NULL OR "pulso" BETWEEN 20 AND 250);
ALTER TABLE notas_evolucion ADD CONSTRAINT notas_comentario_ck CHECK (length(trim("comentario")) > 0);
ALTER TABLE notas_evolucion ADD CONSTRAINT notas_compartida_ck CHECK ("visibilidad" <> 'COMPARTIDA' OR ("compartidaEn" IS NOT NULL AND "compartidaPorId" IS NOT NULL));
ALTER TABLE notas_versiones ADD CONSTRAINT notas_versiones_comentario_ck CHECK (length(trim("comentario")) > 0);
ALTER TABLE notas_adendas ADD CONSTRAINT adendas_texto_ck CHECK (length(trim("texto")) > 0);
ALTER TABLE notas_adendas ADD CONSTRAINT adendas_compartida_ck CHECK ("visibilidad" <> 'COMPARTIDA' OR ("compartidaEn" IS NOT NULL AND "compartidaPorId" IS NOT NULL));
