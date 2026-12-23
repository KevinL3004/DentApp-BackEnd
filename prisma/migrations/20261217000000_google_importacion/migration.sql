-- Google Calendar: SOLO importación única (aditiva). Rollback: docs/runbook-agenda.md.

-- CreateEnum
CREATE TYPE "EstadoConexionGoogle" AS ENUM ('ACTIVA', 'REVOCADA');

-- CreateEnum
CREATE TYPE "ModoCalendarioGoogle" AS ENUM ('POR_DOCTOR', 'CLINICA');

-- CreateEnum
CREATE TYPE "EstadoImportacionGoogle" AS ENUM ('PENDIENTE', 'EN_CURSO', 'TERMINADA', 'FALLIDA');

-- CreateTable
CREATE TABLE "google_conexiones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "cuentaCorreo" VARCHAR(254) NOT NULL,
    "refreshTokenCifrado" TEXT NOT NULL,
    "llaveVersion" INTEGER NOT NULL,
    "scopes" VARCHAR(300) NOT NULL,
    "estado" "EstadoConexionGoogle" NOT NULL DEFAULT 'ACTIVA',
    "modo" "ModoCalendarioGoogle" NOT NULL DEFAULT 'POR_DOCTOR',
    "calendarioClinicaId" VARCHAR(1024),
    "calendarioClinicaNombre" VARCHAR(255),
    "conectadoEn" TIMESTAMP(3) NOT NULL,
    "conectadoPorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "google_conexiones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "google_calendarios_doctor" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "conexionId" UUID NOT NULL,
    "doctorId" UUID NOT NULL,
    "calendarioId" VARCHAR(1024) NOT NULL,
    "calendarioNombre" VARCHAR(255) NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "google_calendarios_doctor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "google_importaciones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "estado" "EstadoImportacionGoogle" NOT NULL DEFAULT 'PENDIENTE',
    "iniciadaPorId" UUID NOT NULL,
    "ventanaDesde" TIMESTAMP(3) NOT NULL,
    "ventanaHasta" TIMESTAMP(3) NOT NULL,
    "calendarios" JSONB NOT NULL,
    "indice" INTEGER NOT NULL DEFAULT 0,
    "pageToken" VARCHAR(2048),
    "importados" INTEGER NOT NULL DEFAULT 0,
    "enConflicto" INTEGER NOT NULL DEFAULT 0,
    "omitidos" INTEGER NOT NULL DEFAULT 0,
    "intentos" INTEGER NOT NULL DEFAULT 0,
    "proximoIntento" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bloqueadoHasta" TIMESTAMP(3),
    "errorCodigo" VARCHAR(40),
    "terminadaEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "google_importaciones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "google_conexiones_clinicaId_key" ON "google_conexiones"("clinicaId");

-- CreateIndex
CREATE INDEX "google_calendarios_doctor_conexionId_idx" ON "google_calendarios_doctor"("conexionId");

-- CreateIndex
CREATE UNIQUE INDEX "google_calendarios_doctor_clinicaId_doctorId_key" ON "google_calendarios_doctor"("clinicaId", "doctorId");

-- CreateIndex
CREATE UNIQUE INDEX "google_importaciones_clinicaId_key" ON "google_importaciones"("clinicaId");

-- CreateIndex
CREATE INDEX "google_importaciones_estado_proximoIntento_idx" ON "google_importaciones"("estado", "proximoIntento");

-- AddForeignKey
ALTER TABLE "google_conexiones" ADD CONSTRAINT "google_conexiones_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_conexiones" ADD CONSTRAINT "google_conexiones_conectadoPorId_clinicaId_fkey" FOREIGN KEY ("conectadoPorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_calendarios_doctor" ADD CONSTRAINT "google_calendarios_doctor_conexionId_fkey" FOREIGN KEY ("conexionId") REFERENCES "google_conexiones"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_calendarios_doctor" ADD CONSTRAINT "google_calendarios_doctor_doctorId_clinicaId_fkey" FOREIGN KEY ("doctorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_importaciones" ADD CONSTRAINT "google_importaciones_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_importaciones" ADD CONSTRAINT "google_importaciones_iniciadaPorId_clinicaId_fkey" FOREIGN KEY ("iniciadaPorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- La ventana de importación es un rango válido.
ALTER TABLE google_importaciones ADD CONSTRAINT google_importaciones_ventana_ck CHECK ("ventanaHasta" > "ventanaDesde");
