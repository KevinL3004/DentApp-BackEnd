-- Normalización del correo (único global, siempre recortado y en minúsculas).
-- No borra nada: si tras normalizar hay correos repetidos entre clínicas, la
-- migración falla y hay que resolverlos a mano antes de volver a ejecutarla.
UPDATE "usuarios" SET "correo" = lower(btrim("correo"));
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "usuarios" GROUP BY "correo" HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Hay correos repetidos entre clinicas: resolver a mano antes de migrar';
  END IF;
END $$;

-- CreateEnum
CREATE TYPE "Cliente" AS ENUM ('WEB', 'MOVIL');

-- DropForeignKey
ALTER TABLE "auditoria" DROP CONSTRAINT "auditoria_clinicaId_fkey";

-- DropIndex
DROP INDEX "usuarios_clinicaId_correo_key";

-- AlterTable
ALTER TABLE "auditoria" ADD COLUMN     "cliente" TEXT,
ADD COLUMN     "userAgent" TEXT,
ALTER COLUMN "clinicaId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "usuarios" ADD COLUMN     "bloqueadoHasta" TIMESTAMP(3),
ADD COLUMN     "debeCambiarPassword" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "intentosFallidos" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "mfaSecretoCifrado" TEXT,
ADD COLUMN     "mfaUltimoPaso" INTEGER;

-- CreateTable
CREATE TABLE "sesiones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "cliente" "Cliente" NOT NULL,
    "dispositivoId" UUID NOT NULL,
    "dispositivoNombre" TEXT,
    "ip" TEXT,
    "ultimaActividadEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "revocadaEn" TIMESTAMP(3),
    "motivoRevocacion" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "sesiones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "sesionId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "codigos_recuperacion" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "codigoHash" CHAR(64) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "codigos_recuperacion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sesiones_usuarioId_revocadaEn_idx" ON "sesiones"("usuarioId", "revocadaEn");

-- CreateIndex
CREATE INDEX "sesiones_usuarioId_dispositivoId_idx" ON "sesiones"("usuarioId", "dispositivoId");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_tokenHash_key" ON "refresh_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "refresh_tokens_sesionId_idx" ON "refresh_tokens"("sesionId");

-- CreateIndex
CREATE INDEX "codigos_recuperacion_usuarioId_idx" ON "codigos_recuperacion"("usuarioId");

-- CreateIndex
CREATE INDEX "auditoria_clinicaId_creadoEn_idx" ON "auditoria"("clinicaId", "creadoEn");

-- CreateIndex
CREATE INDEX "auditoria_clinicaId_usuarioId_creadoEn_idx" ON "auditoria"("clinicaId", "usuarioId", "creadoEn");

-- CreateIndex
CREATE INDEX "usuarios_clinicaId_rol_idx" ON "usuarios"("clinicaId", "rol");

-- CreateIndex
CREATE UNIQUE INDEX "usuarios_correo_key" ON "usuarios"("correo");

-- AddForeignKey
ALTER TABLE "sesiones" ADD CONSTRAINT "sesiones_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sesiones" ADD CONSTRAINT "sesiones_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_sesionId_fkey" FOREIGN KEY ("sesionId") REFERENCES "sesiones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "codigos_recuperacion" ADD CONSTRAINT "codigos_recuperacion_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auditoria" ADD CONSTRAINT "auditoria_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Auditoría inmutable a nivel de base de datos (solo inserción).
CREATE FUNCTION auditoria_inmutable() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'auditoria es solo de insercion'; END $$;

CREATE TRIGGER auditoria_no_update_delete BEFORE UPDATE OR DELETE ON "auditoria"
  FOR EACH ROW EXECUTE FUNCTION auditoria_inmutable();

CREATE TRIGGER auditoria_no_truncate BEFORE TRUNCATE ON "auditoria"
  FOR EACH STATEMENT EXECUTE FUNCTION auditoria_inmutable();
