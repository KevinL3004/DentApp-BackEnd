-- Lanzamiento B0 (1/5) perfil_archivos: datos del perfil del paciente, configuración del portal por clínica,
-- tutores y metadatos de archivos (R2). ADITIVA: solo columnas nullable/con valor por defecto y tablas nuevas.
-- Rollback manual: prisma/rollback/20261218000000_perfil_archivos.down.sql (destructivo; respaldo previo).

-- CreateEnum
CREATE TYPE "EstadoCivil" AS ENUM ('SOLTERO', 'CASADO', 'UNIDO', 'DIVORCIADO', 'VIUDO', 'OTRO');

-- CreateEnum
CREATE TYPE "Parentesco" AS ENUM ('MADRE', 'PADRE', 'TUTOR_LEGAL', 'OTRO');

-- CreateEnum
CREATE TYPE "PropositoArchivo" AS ENUM ('FOTO_PACIENTE', 'COMPROBANTE', 'LOGO_CLINICA', 'FIRMA_USUARIO');

-- CreateEnum
CREATE TYPE "EstadoArchivo" AS ENUM ('PENDIENTE', 'LISTO');

-- AlterTable
ALTER TABLE "clinicas" ADD COLUMN     "logoArchivoId" UUID,
ADD COLUMN     "montoReserva" DECIMAL(10,2) NOT NULL DEFAULT 200,
ADD COLUMN     "portalActivo" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "portalAnticipacionMinHoras" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "portalMediosPago" VARCHAR(1000),
ADD COLUMN     "portalSlug" VARCHAR(40),
ADD COLUMN     "portalTelefono" VARCHAR(12);

-- AlterTable
ALTER TABLE "pacientes" ADD COLUMN     "correo" VARCHAR(254),
ADD COLUMN     "dpiCifrado" TEXT,
ADD COLUMN     "dpiFinal" CHAR(4),
ADD COLUMN     "dpiHmac" CHAR(64),
ADD COLUMN     "estadoCivil" "EstadoCivil",
ADD COLUMN     "fotoArchivoId" UUID,
ADD COLUMN     "municipioCodigo" VARCHAR(4),
ADD COLUMN     "ocupacion" VARCHAR(80);

-- AlterTable
ALTER TABLE "usuarios" ADD COLUMN     "firmaArchivoId" UUID;

-- CreateTable
CREATE TABLE "archivos" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "proposito" "PropositoArchivo" NOT NULL,
    "pacienteId" UUID,
    "claveObjeto" VARCHAR(200) NOT NULL,
    "mime" VARCHAR(20) NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "subidoPorUsuarioId" UUID,
    "subidoPorCuentaId" UUID,
    "estado" "EstadoArchivo" NOT NULL DEFAULT 'PENDIENTE',
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "archivos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tutores_paciente" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "nombre" VARCHAR(120) NOT NULL,
    "parentesco" "Parentesco" NOT NULL,
    "celular" VARCHAR(12) NOT NULL,
    "dpiHmac" CHAR(64),
    "dpiCifrado" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "tutores_paciente_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "archivos_claveObjeto_key" ON "archivos"("claveObjeto");

-- CreateIndex
CREATE INDEX "archivos_clinicaId_pacienteId_idx" ON "archivos"("clinicaId", "pacienteId");

-- CreateIndex
CREATE INDEX "archivos_estado_creadoEn_idx" ON "archivos"("estado", "creadoEn");

-- CreateIndex
CREATE UNIQUE INDEX "archivos_id_clinicaId_key" ON "archivos"("id", "clinicaId");

-- CreateIndex
CREATE INDEX "tutores_paciente_clinicaId_pacienteId_idx" ON "tutores_paciente"("clinicaId", "pacienteId");

-- CreateIndex
CREATE UNIQUE INDEX "clinicas_portalSlug_key" ON "clinicas"("portalSlug");

-- CreateIndex
CREATE UNIQUE INDEX "paciente_dpi_unico" ON "pacientes"("clinicaId", "dpiHmac") WHERE ("dpiHmac" IS NOT NULL AND "borradoEn" IS NULL);

-- AddForeignKey
ALTER TABLE "clinicas" ADD CONSTRAINT "clinicas_logoArchivoId_fkey" FOREIGN KEY ("logoArchivoId") REFERENCES "archivos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "usuarios" ADD CONSTRAINT "usuarios_firmaArchivoId_clinicaId_fkey" FOREIGN KEY ("firmaArchivoId", "clinicaId") REFERENCES "archivos"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pacientes" ADD CONSTRAINT "pacientes_fotoArchivoId_clinicaId_fkey" FOREIGN KEY ("fotoArchivoId", "clinicaId") REFERENCES "archivos"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "archivos" ADD CONSTRAINT "archivos_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "archivos" ADD CONSTRAINT "archivos_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tutores_paciente" ADD CONSTRAINT "tutores_paciente_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================================
-- SQL MANUAL (Prisma no modela CHECK). Aditivo: ninguna fila existente se modifica.
-- =====================================================================================

-- Perfil del paciente: DPI siempre como trío coherente (índice ciego + cifrado + 4 últimos).
ALTER TABLE pacientes ADD CONSTRAINT pacientes_dpi_ck CHECK (
  ("dpiHmac" IS NULL) = ("dpiCifrado" IS NULL)
  AND ("dpiHmac" IS NULL) = ("dpiFinal" IS NULL)
  AND ("dpiFinal" IS NULL OR "dpiFinal" ~ '^[0-9]{4}$')
);

-- Configuración del portal por clínica.
ALTER TABLE clinicas ADD CONSTRAINT clinicas_portal_slug_ck CHECK ("portalSlug" IS NULL OR "portalSlug" ~ '^[a-z0-9][a-z0-9-]{2,39}$');
ALTER TABLE clinicas ADD CONSTRAINT clinicas_portal_activo_ck CHECK (NOT "portalActivo" OR "portalSlug" IS NOT NULL);
ALTER TABLE clinicas ADD CONSTRAINT clinicas_monto_reserva_ck CHECK ("montoReserva" >= 0);
ALTER TABLE clinicas ADD CONSTRAINT clinicas_portal_anticipacion_ck CHECK ("portalAnticipacionMinHoras" BETWEEN 0 AND 720);

-- Archivos: solo JPEG/PNG (sin PDF subidos), hasta 5 MB, clave y huella con formato fijo.
ALTER TABLE archivos ADD CONSTRAINT archivos_mime_ck CHECK ("mime" IN ('image/jpeg', 'image/png'));
ALTER TABLE archivos ADD CONSTRAINT archivos_bytes_ck CHECK ("bytes" BETWEEN 1 AND 5242880);
ALTER TABLE archivos ADD CONSTRAINT archivos_sha256_ck CHECK ("sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE archivos ADD CONSTRAINT archivos_autor_ck CHECK ("subidoPorUsuarioId" IS NOT NULL OR "subidoPorCuentaId" IS NOT NULL);
-- Coherencia del propósito: foto y comprobante pertenecen a un paciente; logo y firma no, y los sube solo el personal.
ALTER TABLE archivos ADD CONSTRAINT archivos_paciente_ck CHECK (("proposito" IN ('FOTO_PACIENTE', 'COMPROBANTE')) = ("pacienteId" IS NOT NULL));
ALTER TABLE archivos ADD CONSTRAINT archivos_proposito_autor_ck CHECK (
  "proposito" NOT IN ('LOGO_CLINICA', 'FIRMA_USUARIO') OR ("subidoPorUsuarioId" IS NOT NULL AND "subidoPorCuentaId" IS NULL));

-- Tutores: celular E.164 de Guatemala (como el del paciente).
ALTER TABLE tutores_paciente ADD CONSTRAINT tutores_celular_ck CHECK ("celular" ~ '^\+502[0-9]{8}$');
ALTER TABLE tutores_paciente ADD CONSTRAINT tutores_dpi_ck CHECK (("dpiHmac" IS NULL) = ("dpiCifrado" IS NULL));

-- El logo de una clínica debe ser un archivo LOGO_CLINICA de la MISMA clínica (la FK es simple: ver schema.prisma).
CREATE FUNCTION clinicas_logo_coherente() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."logoArchivoId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM archivos WHERE id = NEW."logoArchivoId" AND "clinicaId" = NEW.id AND "proposito" = 'LOGO_CLINICA'
  ) THEN
    RAISE EXCEPTION 'El logo debe ser un archivo LOGO_CLINICA de la misma clinica';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clinicas_logo_coherente BEFORE INSERT OR UPDATE OF "logoArchivoId" ON clinicas
  FOR EACH ROW EXECUTE FUNCTION clinicas_logo_coherente();
