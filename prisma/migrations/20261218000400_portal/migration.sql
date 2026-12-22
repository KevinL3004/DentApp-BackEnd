-- Lanzamiento B0 (5/5) portal: cuentas de pacientes, enlaces, solicitudes, sesiones, comprobantes, notificaciones
-- y recreación de las exclusion constraints de solape para que SOLICITADA ocupe horario.
-- Rollback manual: prisma/rollback/20261218000400_portal.down.sql.

-- Antes de cualquier DDL: guard, tiempo máximo de espera y bloqueo de escrituras de `citas`
-- (todo es una sola transacción; así no hay DDL a medias si el guard falla o el candado no se obtiene).
-- Hoy nadie crea citas SOLICITADA: si existiera alguna, se aborta con un mensaje claro.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM citas WHERE "estado" = 'SOLICITADA') THEN
    RAISE EXCEPTION 'Existen citas SOLICITADA antes de activar el portal: revisar antes de recrear las constraints de solape';
  END IF;
END $$;

-- Sin ventana sin protección: se bloquean las escrituras de `citas` durante el cambio (todo es una sola transacción).
SET LOCAL lock_timeout = '10s';
LOCK TABLE citas IN SHARE ROW EXCLUSIVE MODE;


-- CreateEnum
CREATE TYPE "RelacionPortal" AS ENUM ('TITULAR', 'TUTOR');

-- CreateEnum
CREATE TYPE "MetodoVerificacion" AS ENUM ('LLAMADA_NUMERO_FICHA', 'PRESENCIAL_DPI');

-- CreateEnum
CREATE TYPE "MotivoRevocacionEnlace" AS ENUM ('BAJA_CUENTA', 'MAYORIA_EDAD', 'PERSONAL', 'TUTOR_REVOCADO', 'SUSPENDIDO_RESTABLECIMIENTO');

-- CreateEnum
CREATE TYPE "EstadoSolicitudPortal" AS ENUM ('PENDIENTE', 'APROBADA', 'DENEGADA', 'VENCIDA');

-- CreateEnum
CREATE TYPE "EstadoSolicitudBorrado" AS ENUM ('PENDIENTE', 'ATENDIDA', 'DESCARTADA');

-- CreateEnum
CREATE TYPE "EstadoComprobante" AS ENUM ('PENDIENTE', 'VALIDADO', 'RECHAZADO');

-- CreateEnum
CREATE TYPE "MotivoRechazoComprobante" AS ENUM ('ILEGIBLE', 'MONTO_INCORRECTO', 'DEPOSITO_NO_ENCONTRADO', 'OTRO');

-- CreateEnum
CREATE TYPE "TipoNotificacionPaciente" AS ENUM ('SOLICITUD_APROBADA', 'SOLICITUD_DENEGADA', 'CITA_APARTADA', 'COMPROBANTE_RECIBIDO', 'COMPROBANTE_RECHAZADO', 'CITA_CONFIRMADA', 'CITA_CANCELADA', 'TUTOR_ACCESO_POR_TERMINAR', 'NUEVO_INICIO_SESION', 'PASSWORD_CAMBIADA', 'PASSWORD_TEMPORAL_ASIGNADA');

-- DropIndex
DROP INDEX "citas_activas_inicio_idx";

-- CreateTable
CREATE TABLE "cuentas_paciente" (
    "id" UUID NOT NULL,
    "nombres" VARCHAR(80) NOT NULL,
    "apellidos" VARCHAR(80) NOT NULL,
    "fechaNacimiento" DATE NOT NULL,
    "celularNormalizado" VARCHAR(12),
    "correoNormalizado" VARCHAR(254),
    "passwordHash" TEXT NOT NULL,
    "debeCambiarPassword" BOOLEAN NOT NULL DEFAULT false,
    "passwordTemporalExpiraEn" TIMESTAMP(3),
    "intentosFallidos" INTEGER NOT NULL DEFAULT 0,
    "bloqueadoHasta" TIMESTAMP(3),
    "bloqueosEn24h" INTEGER NOT NULL DEFAULT 0,
    "bloqueoNivel" INTEGER NOT NULL DEFAULT 0,
    "bloqueosVentanaInicioEn" TIMESTAMP(3),
    "cambiosIdentificadorHoy" INTEGER NOT NULL DEFAULT 0,
    "cambiosIdentificadorFecha" DATE,
    "terminosVersion" VARCHAR(20) NOT NULL,
    "terminosAceptadosEn" TIMESTAMP(3) NOT NULL,
    "privacidadVersion" VARCHAR(20) NOT NULL,
    "privacidadAceptadaEn" TIMESTAMP(3) NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "cuentas_paciente_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enlaces_portal" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "cuentaPacienteId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "relacion" "RelacionPortal" NOT NULL,
    "solicitudId" UUID,
    "aprobadoPorId" UUID NOT NULL,
    "metodoVerificacion" "MetodoVerificacion" NOT NULL,
    "aprobadoEn" TIMESTAMP(3) NOT NULL,
    "revocadoEn" TIMESTAMP(3),
    "revocadoMotivo" "MotivoRevocacionEnlace",
    "revocadoPorId" UUID,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "enlaces_portal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "solicitudes_portal" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "cuentaPacienteId" UUID,
    "tipo" "RelacionPortal" NOT NULL,
    "nombres" VARCHAR(80) NOT NULL,
    "apellidos" VARCHAR(80) NOT NULL,
    "fechaNacimiento" DATE NOT NULL,
    "celular" VARCHAR(12),
    "correo" VARCHAR(254),
    "dpiHmac" CHAR(64),
    "dpiCifrado" TEXT,
    "identificadorEnUso" BOOLEAN NOT NULL DEFAULT false,
    "estado" "EstadoSolicitudPortal" NOT NULL DEFAULT 'PENDIENTE',
    "resueltaPorId" UUID,
    "resueltaEn" TIMESTAMP(3),
    "metodoVerificacion" "MetodoVerificacion",
    "denegacionMotivo" VARCHAR(200),
    "pacienteId" UUID,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "solicitudes_portal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "solicitudes_borrado_portal" (
    "id" UUID NOT NULL,
    "clinicaId" UUID,
    "identificadorHmac" CHAR(64) NOT NULL,
    "estado" "EstadoSolicitudBorrado" NOT NULL DEFAULT 'PENDIENTE',
    "atendidaPorId" UUID,
    "atendidaEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "solicitudes_borrado_portal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sesiones_portal" (
    "id" UUID NOT NULL,
    "cuentaPacienteId" UUID NOT NULL,
    "cliente" "Cliente" NOT NULL,
    "dispositivoId" UUID NOT NULL,
    "dispositivoNombre" VARCHAR(200),
    "ip" TEXT,
    "ultimaActividadEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "expiraAbsolutoEn" TIMESTAMP(3) NOT NULL,
    "revocadaEn" TIMESTAMP(3),
    "motivoRevocacion" TEXT,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "sesiones_portal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens_portal" (
    "id" UUID NOT NULL,
    "sesionId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "refresh_tokens_portal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bloqueos_ip_portal" (
    "id" UUID NOT NULL,
    "cuentaPacienteId" UUID NOT NULL,
    "ipHash" CHAR(64) NOT NULL,
    "fallos" INTEGER NOT NULL DEFAULT 0,
    "ventanaInicioEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bloqueadoHasta" TIMESTAMP(3),
    "actualizadoEn" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bloqueos_ip_portal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comprobantes_portal" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "citaId" UUID NOT NULL,
    "cargoId" UUID NOT NULL,
    "archivoId" UUID NOT NULL,
    "cuentaPacienteId" UUID NOT NULL,
    "monto" DECIMAL(10,2) NOT NULL,
    "pagadoEn" TIMESTAMP(3) NOT NULL,
    "medio" "MedioPago" NOT NULL,
    "referencia" VARCHAR(60) NOT NULL,
    "estado" "EstadoComprobante" NOT NULL DEFAULT 'PENDIENTE',
    "rechazoMotivo" "MotivoRechazoComprobante",
    "revisadoPorId" UUID,
    "revisadoEn" TIMESTAMP(3),
    "pagoId" UUID,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "comprobantes_portal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notificaciones_paciente" (
    "id" UUID NOT NULL,
    "clinicaId" UUID,
    "cuentaPacienteId" UUID NOT NULL,
    "enlaceId" UUID,
    "tipo" "TipoNotificacionPaciente" NOT NULL,
    "sesionPortalId" UUID,
    "citaId" UUID,
    "leidaEn" TIMESTAMP(3),
    "claveDedupe" VARCHAR(120) NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notificaciones_paciente_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cuenta_paciente_celular_unico" ON "cuentas_paciente"("celularNormalizado");

-- CreateIndex
CREATE UNIQUE INDEX "cuenta_paciente_correo_unico" ON "cuentas_paciente"("correoNormalizado");

-- CreateIndex
CREATE INDEX "enlaces_portal_clinicaId_pacienteId_idx" ON "enlaces_portal"("clinicaId", "pacienteId");

-- CreateIndex
CREATE INDEX "enlaces_portal_cuentaPacienteId_revocadoEn_idx" ON "enlaces_portal"("cuentaPacienteId", "revocadoEn");

-- CreateIndex
CREATE UNIQUE INDEX "enlaces_portal_id_clinicaId_key" ON "enlaces_portal"("id", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "enlace_titular_unico" ON "enlaces_portal"("pacienteId") WHERE ("relacion" = 'TITULAR' AND "revocadoEn" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "enlace_cuenta_paciente_unico" ON "enlaces_portal"("cuentaPacienteId", "pacienteId") WHERE ("revocadoEn" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "enlace_titular_por_clinica_unico" ON "enlaces_portal"("cuentaPacienteId", "clinicaId") WHERE ("relacion" = 'TITULAR' AND "revocadoEn" IS NULL);

-- CreateIndex
CREATE INDEX "solicitudes_portal_clinicaId_estado_creadoEn_idx" ON "solicitudes_portal"("clinicaId", "estado", "creadoEn");

-- CreateIndex
CREATE UNIQUE INDEX "solicitudes_portal_id_clinicaId_key" ON "solicitudes_portal"("id", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "solicitud_pendiente_cuenta" ON "solicitudes_portal"("cuentaPacienteId", "clinicaId") WHERE ("estado" = 'PENDIENTE' AND "tipo" = 'TITULAR' AND "cuentaPacienteId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "solicitudes_borrado_portal_estado_clinicaId_creadoEn_idx" ON "solicitudes_borrado_portal"("estado", "clinicaId", "creadoEn");

-- CreateIndex
CREATE UNIQUE INDEX "borrado_pendiente_identificador" ON "solicitudes_borrado_portal"("identificadorHmac") WHERE ("estado" = 'PENDIENTE');

-- CreateIndex
CREATE INDEX "sesiones_portal_cuentaPacienteId_revocadaEn_idx" ON "sesiones_portal"("cuentaPacienteId", "revocadaEn");

-- CreateIndex
CREATE INDEX "sesiones_portal_cuentaPacienteId_dispositivoId_idx" ON "sesiones_portal"("cuentaPacienteId", "dispositivoId");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_portal_tokenHash_key" ON "refresh_tokens_portal"("tokenHash");

-- CreateIndex
CREATE INDEX "refresh_tokens_portal_sesionId_idx" ON "refresh_tokens_portal"("sesionId");

-- CreateIndex
CREATE UNIQUE INDEX "bloqueos_ip_portal_cuentaPacienteId_ipHash_key" ON "bloqueos_ip_portal"("cuentaPacienteId", "ipHash");

-- CreateIndex
CREATE INDEX "comprobantes_portal_clinicaId_estado_creadoEn_idx" ON "comprobantes_portal"("clinicaId", "estado", "creadoEn");

-- CreateIndex
CREATE UNIQUE INDEX "comprobante_pendiente_por_cita" ON "comprobantes_portal"("citaId") WHERE ("estado" = 'PENDIENTE' AND "borradoEn" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "notificaciones_paciente_claveDedupe_key" ON "notificaciones_paciente"("claveDedupe");

-- CreateIndex
CREATE INDEX "notificaciones_paciente_cuentaPacienteId_leidaEn_creadoEn_idx" ON "notificaciones_paciente"("cuentaPacienteId", "leidaEn", "creadoEn");

-- CreateIndex
CREATE INDEX "citas_activas_inicio_idx" ON "citas"("clinicaId", "inicio") WHERE (("estado" = 'SOLICITADA' OR "estado" = 'AGENDADA' OR "estado" = 'CONFIRMADA') AND "borradoEn" IS NULL);

-- AddForeignKey
ALTER TABLE "enlaces_portal" ADD CONSTRAINT "enlaces_portal_cuentaPacienteId_fkey" FOREIGN KEY ("cuentaPacienteId") REFERENCES "cuentas_paciente"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enlaces_portal" ADD CONSTRAINT "enlaces_portal_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enlaces_portal" ADD CONSTRAINT "enlaces_portal_solicitudId_clinicaId_fkey" FOREIGN KEY ("solicitudId", "clinicaId") REFERENCES "solicitudes_portal"("id", "clinicaId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "solicitudes_portal" ADD CONSTRAINT "solicitudes_portal_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "solicitudes_portal" ADD CONSTRAINT "solicitudes_portal_cuentaPacienteId_fkey" FOREIGN KEY ("cuentaPacienteId") REFERENCES "cuentas_paciente"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "solicitudes_portal" ADD CONSTRAINT "solicitudes_portal_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sesiones_portal" ADD CONSTRAINT "sesiones_portal_cuentaPacienteId_fkey" FOREIGN KEY ("cuentaPacienteId") REFERENCES "cuentas_paciente"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens_portal" ADD CONSTRAINT "refresh_tokens_portal_sesionId_fkey" FOREIGN KEY ("sesionId") REFERENCES "sesiones_portal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bloqueos_ip_portal" ADD CONSTRAINT "bloqueos_ip_portal_cuentaPacienteId_fkey" FOREIGN KEY ("cuentaPacienteId") REFERENCES "cuentas_paciente"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes_portal" ADD CONSTRAINT "comprobantes_portal_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes_portal" ADD CONSTRAINT "comprobantes_portal_citaId_clinicaId_fkey" FOREIGN KEY ("citaId", "clinicaId") REFERENCES "citas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes_portal" ADD CONSTRAINT "comprobantes_portal_cargoId_clinicaId_fkey" FOREIGN KEY ("cargoId", "clinicaId") REFERENCES "cargos"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "comprobantes_portal" ADD CONSTRAINT "comprobantes_portal_archivoId_clinicaId_fkey" FOREIGN KEY ("archivoId", "clinicaId") REFERENCES "archivos"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notificaciones_paciente" ADD CONSTRAINT "notificaciones_paciente_cuentaPacienteId_fkey" FOREIGN KEY ("cuentaPacienteId") REFERENCES "cuentas_paciente"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notificaciones_paciente" ADD CONSTRAINT "notificaciones_paciente_enlaceId_fkey" FOREIGN KEY ("enlaceId") REFERENCES "enlaces_portal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- =====================================================================================
-- SQL MANUAL: CHECK y recreación de las exclusion constraints para que SOLICITADA ocupe horario.
-- =====================================================================================

-- La cuenta de paciente identifica por celular o correo (al menos uno mientras exista).
ALTER TABLE cuentas_paciente ADD CONSTRAINT cuentas_identificador_ck CHECK ("celularNormalizado" IS NOT NULL OR "correoNormalizado" IS NOT NULL);
ALTER TABLE cuentas_paciente ADD CONSTRAINT cuentas_celular_ck CHECK ("celularNormalizado" IS NULL OR "celularNormalizado" ~ '^\+502[0-9]{8}$');
ALTER TABLE cuentas_paciente ADD CONSTRAINT cuentas_correo_ck CHECK ("correoNormalizado" IS NULL OR ("correoNormalizado" = lower(trim("correoNormalizado")) AND "correoNormalizado" LIKE '%_@_%'));
ALTER TABLE cuentas_paciente ADD CONSTRAINT cuentas_contadores_ck CHECK (
  "intentosFallidos" >= 0 AND "bloqueosEn24h" >= 0 AND "bloqueoNivel" BETWEEN 0 AND 2 AND "cambiosIdentificadorHoy" >= 0);

ALTER TABLE enlaces_portal ADD CONSTRAINT enlaces_revocacion_ck CHECK (("revocadoEn" IS NULL) = ("revocadoMotivo" IS NULL));

ALTER TABLE solicitudes_portal ADD CONSTRAINT solicitudes_identificador_ck CHECK ("celular" IS NOT NULL OR "correo" IS NOT NULL);
ALTER TABLE solicitudes_portal ADD CONSTRAINT solicitudes_celular_ck CHECK ("celular" IS NULL OR "celular" ~ '^\+502[0-9]{8}$');
ALTER TABLE solicitudes_portal ADD CONSTRAINT solicitudes_resolucion_ck CHECK (("estado" = 'PENDIENTE') = ("resueltaEn" IS NULL));
ALTER TABLE solicitudes_portal ADD CONSTRAINT solicitudes_aprobada_ck CHECK (
  "estado" <> 'APROBADA' OR ("metodoVerificacion" IS NOT NULL AND "pacienteId" IS NOT NULL AND "cuentaPacienteId" IS NOT NULL AND "resueltaPorId" IS NOT NULL));
ALTER TABLE solicitudes_portal ADD CONSTRAINT solicitudes_denegada_ck CHECK ("estado" <> 'DENEGADA' OR ("denegacionMotivo" IS NOT NULL AND "resueltaPorId" IS NOT NULL));

ALTER TABLE sesiones_portal ADD CONSTRAINT sesiones_portal_expira_ck CHECK ("expiraEn" <= "expiraAbsolutoEn");
ALTER TABLE bloqueos_ip_portal ADD CONSTRAINT bloqueos_ip_fallos_ck CHECK ("fallos" >= 0);

ALTER TABLE comprobantes_portal ADD CONSTRAINT comprobantes_monto_ck CHECK ("monto" > 0);
ALTER TABLE comprobantes_portal ADD CONSTRAINT comprobantes_medio_ck CHECK ("medio" <> 'EFECTIVO');
ALTER TABLE comprobantes_portal ADD CONSTRAINT comprobantes_referencia_ck CHECK (length(trim("referencia")) > 0);
ALTER TABLE comprobantes_portal ADD CONSTRAINT comprobantes_resolucion_ck CHECK (
  ("estado" <> 'RECHAZADO' OR ("rechazoMotivo" IS NOT NULL AND "revisadoPorId" IS NOT NULL))
  AND ("estado" <> 'VALIDADO' OR ("pagoId" IS NOT NULL AND "revisadoPorId" IS NOT NULL)));

-- ---- SOLICITADA ocupa horario (RN-PP-18): el guard y el LOCK están al inicio de esta migración ----
ALTER TABLE citas DROP CONSTRAINT citas_sin_solape_doctor;
ALTER TABLE citas DROP CONSTRAINT citas_sin_solape_sillon;

ALTER TABLE citas ADD CONSTRAINT citas_sin_solape_doctor EXCLUDE USING gist (
  "doctorId" WITH =, tsrange("inicio", "fin", '[)') WITH &&
) WHERE ("estado" IN ('SOLICITADA','AGENDADA','CONFIRMADA') AND "borradoEn" IS NULL AND NOT "sobrecupo" AND "conflicto" IS NULL);

ALTER TABLE citas ADD CONSTRAINT citas_sin_solape_sillon EXCLUDE USING gist (
  "sillonId" WITH =, tsrange("inicio", "fin", '[)') WITH &&
) WHERE ("sillonId" IS NOT NULL AND "estado" IN ('SOLICITADA','AGENDADA','CONFIRMADA') AND "borradoEn" IS NULL AND "conflicto" IS NULL);
