-- Agenda (Fase 1a). Parte generada por Prisma (migrate diff) + SQL manual que Prisma no modela.

CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateEnum
CREATE TYPE "EstadoCita" AS ENUM ('SOLICITADA', 'AGENDADA', 'CONFIRMADA', 'ATENDIDA', 'NO_ASISTIO', 'CANCELADA');

-- CreateEnum
CREATE TYPE "CanalCita" AS ENUM ('MOVIL', 'WEB', 'PORTAL');

-- CreateEnum
CREATE TYPE "ConflictoCita" AS ENUM ('SOLAPE_DOCTOR', 'SOLAPE_SILLON', 'FUERA_DE_HORARIO');

-- CreateEnum
CREATE TYPE "RespuestaConfirmacion" AS ENUM ('SIN_RESPUESTA', 'ASISTIRA', 'NO_ASISTIRA');

-- CreateEnum
CREATE TYPE "MedioContacto" AS ENUM ('LLAMADA', 'WHATSAPP', 'EN_PERSONA');

-- CreateEnum
CREATE TYPE "CanceladaPor" AS ENUM ('PACIENTE', 'CLINICA');

-- CreateEnum
CREATE TYPE "EstadoAviso" AS ENUM ('NO_REQUIERE', 'PENDIENTE', 'NOTIFICADO');

-- CreateEnum
CREATE TYPE "MotivoAviso" AS ENUM ('CANCELACION', 'REPROGRAMACION');

-- CreateEnum
CREATE TYPE "TipoBloqueo" AS ENUM ('FERIADO', 'VACACIONES', 'CURSO', 'PERSONAL', 'OTRO', 'GOOGLE');

-- CreateEnum
CREATE TYPE "OrigenRegistro" AS ENUM ('WEB', 'MOVIL', 'GOOGLE');

-- CreateEnum
CREATE TYPE "TipoCatalogo" AS ENUM ('ORIGEN_PACIENTE', 'MOTIVO_CANCELACION');

-- CreateEnum
CREATE TYPE "TipoCargo" AS ENUM ('ANTICIPO', 'CANCELACION');

-- CreateEnum
CREATE TYPE "OrigenCargo" AS ENUM ('PACIENTE_NUEVO', 'CANCELACION_PACIENTE', 'NO_ASISTIO', 'REPROGRAMACION_COMO_CANCELACION');

-- CreateEnum
CREATE TYPE "EstadoCargo" AS ENUM ('PENDIENTE', 'PAGADO', 'EXONERADO', 'ANULADO', 'RETENIDO');

-- CreateEnum
CREATE TYPE "MedioPago" AS ENUM ('EFECTIVO', 'TRANSFERENCIA', 'DEPOSITO', 'TARJETA', 'OTRO');

-- CreateEnum
CREATE TYPE "ResultadoOperacion" AS ENUM ('APLICADA', 'CONFLICTO_VERSION', 'CONFLICTO_HORARIO', 'RECHAZADA');

-- AlterTable
ALTER TABLE "clinicas" ADD COLUMN     "horarioProvisional" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "usuarios" ADD COLUMN     "cambioSeq" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "sync_contador" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "clinicaId" UUID NOT NULL,
    "valor" INTEGER NOT NULL DEFAULT 0,
    "epoca" UUID NOT NULL DEFAULT gen_random_uuid(),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "sync_contador_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pacientes" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "nombres" VARCHAR(80) NOT NULL,
    "apellidos" VARCHAR(80) NOT NULL,
    "telefono" VARCHAR(12) NOT NULL,
    "busqueda" VARCHAR(200) NOT NULL,
    "fechaNacimiento" DATE,
    "origenId" UUID NOT NULL,
    "origenTexto" VARCHAR(80),
    "campanaOrigen" VARCHAR(80),
    "aceptaWhatsapp" BOOLEAN,
    "aceptaWhatsappPorId" UUID,
    "aceptaWhatsappEn" TIMESTAMP(3),
    "nota" VARCHAR(200),
    "primeraAtencionEn" TIMESTAMP(3),
    "usuarioId" UUID,
    "creadoPorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pacientes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "citas" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "doctorId" UUID NOT NULL,
    "sillonId" UUID,
    "inicio" TIMESTAMP(3) NOT NULL,
    "fin" TIMESTAMP(3) NOT NULL,
    "duracionMin" INTEGER NOT NULL,
    "motivo" VARCHAR(120),
    "estado" "EstadoCita" NOT NULL DEFAULT 'AGENDADA',
    "estadoCambiadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "estadoCambiadoPorId" UUID NOT NULL,
    "canal" "CanalCita" NOT NULL DEFAULT 'MOVIL',
    "creadoPorId" UUID NOT NULL,
    "esPrimeraCita" BOOLEAN NOT NULL,
    "registroTardio" BOOLEAN NOT NULL DEFAULT false,
    "fueraDeHorario" BOOLEAN NOT NULL DEFAULT false,
    "sobrecupo" BOOLEAN NOT NULL DEFAULT false,
    "sobrecupoMotivo" VARCHAR(200),
    "conflicto" "ConflictoCita",
    "reprogramaciones" INTEGER NOT NULL DEFAULT 0,
    "reprogramadaDesdeId" UUID,
    "confirmacionRespuesta" "RespuestaConfirmacion" NOT NULL DEFAULT 'SIN_RESPUESTA',
    "confirmacionMedio" "MedioContacto",
    "confirmacionEn" TIMESTAMP(3),
    "confirmacionPorId" UUID,
    "confirmacionJustificacion" VARCHAR(300),
    "canceladaPor" "CanceladaPor",
    "motivoCancelacionId" UUID,
    "motivoCancelacionTexto" VARCHAR(200),
    "anticipacionHoras" INTEGER,
    "canceladaEn" TIMESTAMP(3),
    "noAsistioJustificacion" VARCHAR(300),
    "correccionMotivo" VARCHAR(200),
    "avisoEstado" "EstadoAviso" NOT NULL DEFAULT 'NO_REQUIERE',
    "avisoMotivo" "MotivoAviso",
    "avisoMedio" "MedioContacto",
    "avisoEn" TIMESTAMP(3),
    "avisoPorId" UUID,
    "avisoSinConsentimientoWhatsapp" BOOLEAN NOT NULL DEFAULT false,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "citas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "horarios_atencion" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "doctorId" UUID,
    "dias" JSONB NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "horarios_atencion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bloqueos" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "doctorId" UUID,
    "inicio" TIMESTAMP(3) NOT NULL,
    "fin" TIMESTAMP(3) NOT NULL,
    "tipo" "TipoBloqueo" NOT NULL,
    "motivoTexto" VARCHAR(120),
    "origen" "OrigenRegistro" NOT NULL,
    "conflicto" BOOLEAN NOT NULL DEFAULT false,
    "creadoPorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "bloqueos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sillones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "nombre" VARCHAR(40) NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "sillones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalogo_entradas" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "catalogo" "TipoCatalogo" NOT NULL,
    "codigo" VARCHAR(40) NOT NULL,
    "nombre" VARCHAR(60) NOT NULL,
    "orden" INTEGER NOT NULL DEFAULT 0,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "pideTexto" BOOLEAN NOT NULL DEFAULT false,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "catalogo_entradas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cargos" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "citaId" UUID,
    "tipo" "TipoCargo" NOT NULL,
    "origen" "OrigenCargo" NOT NULL,
    "montoSugerido" DECIMAL(10,2) NOT NULL,
    "monto" DECIMAL(10,2) NOT NULL,
    "estado" "EstadoCargo" NOT NULL DEFAULT 'PENDIENTE',
    "ajusteMotivo" VARCHAR(200),
    "exoneradoMotivo" VARCHAR(200),
    "exoneradoPorId" UUID,
    "exoneradoEn" TIMESTAMP(3),
    "anuladoMotivo" VARCHAR(200),
    "anuladoEn" TIMESTAMP(3),
    "generadoPorId" UUID NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "cargos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pagos" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "cargoId" UUID NOT NULL,
    "pacienteId" UUID NOT NULL,
    "monto" DECIMAL(10,2) NOT NULL,
    "pagadoEn" TIMESTAMP(3) NOT NULL,
    "medio" "MedioPago" NOT NULL,
    "referencia" VARCHAR(60),
    "comprobanteArchivoId" UUID,
    "registradoPorId" UUID NOT NULL,
    "anuladoEn" TIMESTAMP(3),
    "anuladoMotivo" VARCHAR(200),
    "anuladoPorId" UUID,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),
    "cambioSeq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pagos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_operaciones" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "dispositivoId" UUID NOT NULL,
    "opId" UUID NOT NULL,
    "hash" CHAR(64) NOT NULL,
    "tipo" VARCHAR(40) NOT NULL,
    "entidadId" UUID NOT NULL,
    "resultado" "ResultadoOperacion" NOT NULL,
    "respuesta" JSONB NOT NULL,
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "sync_operaciones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispositivos_sync" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "dispositivoId" UUID NOT NULL,
    "ultimoContactoEn" TIMESTAMP(3) NOT NULL,
    "ultimaRealizadaEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "dispositivos_sync_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sync_contador_clinicaId_key" ON "sync_contador"("clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "pacientes_usuarioId_key" ON "pacientes"("usuarioId");

-- CreateIndex
CREATE INDEX "pacientes_clinicaId_telefono_idx" ON "pacientes"("clinicaId", "telefono");

-- CreateIndex
CREATE INDEX "pacientes_clinicaId_cambioSeq_idx" ON "pacientes"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE INDEX "pacientes_busqueda_trgm" ON "pacientes" USING GIN ("busqueda" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "pacientes_id_clinicaId_key" ON "pacientes"("id", "clinicaId");

-- CreateIndex
CREATE INDEX "citas_clinicaId_inicio_idx" ON "citas"("clinicaId", "inicio");

-- CreateIndex
CREATE INDEX "citas_clinicaId_doctorId_inicio_idx" ON "citas"("clinicaId", "doctorId", "inicio");

-- CreateIndex
CREATE INDEX "citas_clinicaId_pacienteId_inicio_idx" ON "citas"("clinicaId", "pacienteId", "inicio");

-- CreateIndex
CREATE INDEX "citas_clinicaId_cambioSeq_idx" ON "citas"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE INDEX "citas_clinicaId_conflicto_idx" ON "citas"("clinicaId", "conflicto") WHERE ("conflicto" IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "citas_id_clinicaId_key" ON "citas"("id", "clinicaId");

-- CreateIndex
CREATE INDEX "horarios_atencion_clinicaId_cambioSeq_idx" ON "horarios_atencion"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE UNIQUE INDEX "horario_clinica_unico" ON "horarios_atencion"("clinicaId") WHERE ("doctorId" IS NULL AND "borradoEn" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "horario_doctor_unico" ON "horarios_atencion"("clinicaId", "doctorId") WHERE ("doctorId" IS NOT NULL AND "borradoEn" IS NULL);

-- CreateIndex
CREATE INDEX "bloqueos_clinicaId_inicio_idx" ON "bloqueos"("clinicaId", "inicio");

-- CreateIndex
CREATE INDEX "bloqueos_clinicaId_cambioSeq_idx" ON "bloqueos"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE INDEX "sillones_clinicaId_cambioSeq_idx" ON "sillones"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE UNIQUE INDEX "sillones_id_clinicaId_key" ON "sillones"("id", "clinicaId");

-- CreateIndex
CREATE INDEX "catalogo_entradas_clinicaId_cambioSeq_idx" ON "catalogo_entradas"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE UNIQUE INDEX "catalogo_entradas_clinicaId_catalogo_codigo_key" ON "catalogo_entradas"("clinicaId", "catalogo", "codigo");

-- CreateIndex
CREATE UNIQUE INDEX "catalogo_entradas_id_clinicaId_key" ON "catalogo_entradas"("id", "clinicaId");

-- CreateIndex
CREATE INDEX "cargos_clinicaId_pacienteId_estado_idx" ON "cargos"("clinicaId", "pacienteId", "estado");

-- CreateIndex
CREATE INDEX "cargos_clinicaId_cambioSeq_idx" ON "cargos"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE UNIQUE INDEX "cargos_id_clinicaId_key" ON "cargos"("id", "clinicaId");

-- CreateIndex
CREATE UNIQUE INDEX "anticipo_unico_por_paciente" ON "cargos"("pacienteId") WHERE ("tipo" = 'ANTICIPO' AND "estado" <> 'ANULADO' AND "estado" <> 'RETENIDO' AND "borradoEn" IS NULL);

-- CreateIndex
CREATE INDEX "pagos_clinicaId_pacienteId_idx" ON "pagos"("clinicaId", "pacienteId");

-- CreateIndex
CREATE INDEX "pagos_clinicaId_cambioSeq_idx" ON "pagos"("clinicaId", "cambioSeq");

-- CreateIndex
CREATE UNIQUE INDEX "pago_referencia_unica" ON "pagos"("clinicaId", "medio", "referencia") WHERE ("medio" <> 'EFECTIVO' AND "anuladoEn" IS NULL AND "borradoEn" IS NULL);

-- CreateIndex
CREATE INDEX "sync_operaciones_clinicaId_creadoEn_idx" ON "sync_operaciones"("clinicaId", "creadoEn");

-- CreateIndex
CREATE UNIQUE INDEX "sync_operaciones_clinicaId_usuarioId_dispositivoId_opId_key" ON "sync_operaciones"("clinicaId", "usuarioId", "dispositivoId", "opId");

-- CreateIndex
CREATE UNIQUE INDEX "dispositivos_sync_clinicaId_usuarioId_dispositivoId_key" ON "dispositivos_sync"("clinicaId", "usuarioId", "dispositivoId");

-- CreateIndex
CREATE UNIQUE INDEX "usuarios_id_clinicaId_key" ON "usuarios"("id", "clinicaId");

-- AddForeignKey
ALTER TABLE "sync_contador" ADD CONSTRAINT "sync_contador_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pacientes" ADD CONSTRAINT "pacientes_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pacientes" ADD CONSTRAINT "pacientes_origenId_clinicaId_fkey" FOREIGN KEY ("origenId", "clinicaId") REFERENCES "catalogo_entradas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citas" ADD CONSTRAINT "citas_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citas" ADD CONSTRAINT "citas_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citas" ADD CONSTRAINT "citas_doctorId_clinicaId_fkey" FOREIGN KEY ("doctorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citas" ADD CONSTRAINT "citas_sillonId_clinicaId_fkey" FOREIGN KEY ("sillonId", "clinicaId") REFERENCES "sillones"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citas" ADD CONSTRAINT "citas_motivoCancelacionId_clinicaId_fkey" FOREIGN KEY ("motivoCancelacionId", "clinicaId") REFERENCES "catalogo_entradas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "citas" ADD CONSTRAINT "citas_reprogramadaDesdeId_clinicaId_fkey" FOREIGN KEY ("reprogramadaDesdeId", "clinicaId") REFERENCES "citas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cargos" ADD CONSTRAINT "cargos_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cargos" ADD CONSTRAINT "cargos_citaId_clinicaId_fkey" FOREIGN KEY ("citaId", "clinicaId") REFERENCES "citas"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_cargoId_clinicaId_fkey" FOREIGN KEY ("cargoId", "clinicaId") REFERENCES "cargos"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pagos" ADD CONSTRAINT "pagos_pacienteId_clinicaId_fkey" FOREIGN KEY ("pacienteId", "clinicaId") REFERENCES "pacientes"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================================
-- SQL MANUAL (Prisma no modela estos objetos; ver CLAUDE.md "Migraciones": las migraciones
-- siguientes se crean con --create-only y se revisa que no propongan borrarlos).
-- =====================================================================================

-- (las extensiones btree_gist y pg_trgm, "trusted" en PostgreSQL 16, se crean al inicio del archivo)

-- Integridad de citas
ALTER TABLE citas ADD CONSTRAINT citas_duracion_ck CHECK ("duracionMin" BETWEEN 15 AND 240 AND "duracionMin" % 15 = 0);
ALTER TABLE citas ADD CONSTRAINT citas_fin_ck CHECK ("fin" = "inicio" + make_interval(mins => "duracionMin"));
ALTER TABLE citas ADD CONSTRAINT citas_cancelacion_ck CHECK (("estado" = 'CANCELADA') = ("canceladaPor" IS NOT NULL));
ALTER TABLE citas ADD CONSTRAINT citas_sobrecupo_ck CHECK (NOT "sobrecupo" OR "sobrecupoMotivo" IS NOT NULL);

-- RN-AG-03: sin solapamiento del doctor (salvo sobrecupo o cita guardada en conflicto)
ALTER TABLE citas ADD CONSTRAINT citas_sin_solape_doctor EXCLUDE USING gist (
  "doctorId" WITH =, tsrange("inicio", "fin", '[)') WITH &&
) WHERE ("estado" IN ('AGENDADA','CONFIRMADA') AND "borradoEn" IS NULL AND NOT "sobrecupo" AND "conflicto" IS NULL);

-- RN-AG-03: sin solapamiento del sillón (sin excepción de sobrecupo)
ALTER TABLE citas ADD CONSTRAINT citas_sin_solape_sillon EXCLUDE USING gist (
  "sillonId" WITH =, tsrange("inicio", "fin", '[)') WITH &&
) WHERE ("sillonId" IS NOT NULL AND "estado" IN ('AGENDADA','CONFIRMADA') AND "borradoEn" IS NULL AND "conflicto" IS NULL);

ALTER TABLE bloqueos ADD CONSTRAINT bloqueos_rango_ck CHECK ("fin" > "inicio");
ALTER TABLE bloqueos ADD CONSTRAINT bloqueos_otro_ck CHECK ("tipo" <> 'OTRO' OR "motivoTexto" IS NOT NULL);
ALTER TABLE cargos ADD CONSTRAINT cargos_montos_ck CHECK ("monto" >= 0 AND "montoSugerido" >= 0);
ALTER TABLE pagos ADD CONSTRAINT pagos_monto_ck CHECK ("monto" > 0);
ALTER TABLE pagos ADD CONSTRAINT pagos_referencia_ck CHECK ("medio" = 'EFECTIVO' OR "referencia" IS NOT NULL);

-- RN-AG-21 y NOMBRE_DUPLICADO: únicos sin distinguir mayúsculas
CREATE UNIQUE INDEX sillones_nombre_unico ON sillones ("clinicaId", lower("nombre"));
CREATE UNIQUE INDEX catalogo_nombre_unico ON catalogo_entradas ("clinicaId", "catalogo", lower("nombre"));

-- H-12: el índice GIN pacientes_busqueda_trgm lo genera Prisma (arriba); por eso pg_trgm se crea al inicio.

-- Contador de sincronización. Orden global de candados (H-07): clinicas -> sync_contador -> resto.
CREATE FUNCTION asignar_cambio_seq() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Red de seguridad del orden de candados: si el llamador no usó bloquearClinica(tx), se toma aquí.
  PERFORM 1 FROM clinicas WHERE id = NEW."clinicaId" FOR NO KEY UPDATE;
  UPDATE sync_contador SET valor = valor + 1, "actualizadoEn" = now()
   WHERE "clinicaId" = NEW."clinicaId" RETURNING valor INTO NEW."cambioSeq";
  IF NEW."cambioSeq" IS NULL THEN
    RAISE EXCEPTION 'sync_contador inexistente para la clinica';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER pacientes_cambio_seq BEFORE INSERT OR UPDATE ON pacientes FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER citas_cambio_seq BEFORE INSERT OR UPDATE ON citas FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER horarios_cambio_seq BEFORE INSERT OR UPDATE ON horarios_atencion FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER bloqueos_cambio_seq BEFORE INSERT OR UPDATE ON bloqueos FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER sillones_cambio_seq BEFORE INSERT OR UPDATE ON sillones FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER catalogo_cambio_seq BEFORE INSERT OR UPDATE ON catalogo_entradas FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER cargos_cambio_seq BEFORE INSERT OR UPDATE ON cargos FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER pagos_cambio_seq BEFORE INSERT OR UPDATE ON pagos FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();

-- usuarios: solo cuando cambia algo que el móvil necesita (no con login ni contadores).
-- PostgreSQL no admite TG_OP en WHEN: un trigger para INSERT y otro para UPDATE.
CREATE TRIGGER usuarios_cambio_seq_ins BEFORE INSERT ON usuarios FOR EACH ROW EXECUTE FUNCTION asignar_cambio_seq();
CREATE TRIGGER usuarios_cambio_seq_upd BEFORE UPDATE ON usuarios FOR EACH ROW
  WHEN (OLD.nombre IS DISTINCT FROM NEW.nombre OR OLD.rol IS DISTINCT FROM NEW.rol
        OR OLD."borradoEn" IS DISTINCT FROM NEW."borradoEn")
  EXECUTE FUNCTION asignar_cambio_seq();

-- clinicas: SIN cambioSeq (H-07). Un AFTER INSERT crea su fila de sync_contador.
CREATE FUNCTION crear_sync_contador() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO sync_contador (id, "clinicaId", "actualizadoEn") VALUES (gen_random_uuid(), NEW.id, now());
  RETURN NEW;
END $$;
CREATE TRIGGER clinicas_sync_contador AFTER INSERT ON clinicas FOR EACH ROW EXECUTE FUNCTION crear_sync_contador();

-- Clínicas existentes: contador, horario provisional (L-V 08:00-17:00, pausa 12:00-13:00) y catálogos base (P15, P18).
-- Las clínicas nuevas las siembra `inicializarAgendaClinica` (src/modules/agenda/inicializar-clinica.ts).
INSERT INTO sync_contador (id, "clinicaId", "actualizadoEn") SELECT gen_random_uuid(), id, now() FROM clinicas;

INSERT INTO horarios_atencion (id, "clinicaId", dias, "actualizadoEn")
SELECT gen_random_uuid(), id,
  '[{"dia":1,"abierto":true,"apertura":480,"cierre":1020,"pausaInicio":720,"pausaFin":780},
    {"dia":2,"abierto":true,"apertura":480,"cierre":1020,"pausaInicio":720,"pausaFin":780},
    {"dia":3,"abierto":true,"apertura":480,"cierre":1020,"pausaInicio":720,"pausaFin":780},
    {"dia":4,"abierto":true,"apertura":480,"cierre":1020,"pausaInicio":720,"pausaFin":780},
    {"dia":5,"abierto":true,"apertura":480,"cierre":1020,"pausaInicio":720,"pausaFin":780},
    {"dia":6,"abierto":false},{"dia":7,"abierto":false}]'::jsonb,
  now()
FROM clinicas;

INSERT INTO catalogo_entradas (id, "clinicaId", catalogo, codigo, nombre, orden, "pideTexto", "actualizadoEn")
SELECT gen_random_uuid(), c.id, v.catalogo::"TipoCatalogo", v.codigo, v.nombre, v.orden, v.pide, now()
FROM clinicas c CROSS JOIN (VALUES
  ('ORIGEN_PACIENTE', 'RECOMENDACION', 'Recomendación de paciente', 10, false),
  ('ORIGEN_PACIENTE', 'FACEBOOK', 'Facebook', 20, false),
  ('ORIGEN_PACIENTE', 'INSTAGRAM', 'Instagram', 30, false),
  ('ORIGEN_PACIENTE', 'TIKTOK', 'TikTok', 40, false),
  ('ORIGEN_PACIENTE', 'GOOGLE_MAPS', 'Google/Maps', 50, false),
  ('ORIGEN_PACIENTE', 'ROTULO', 'Rótulo/pasaba por aquí', 60, false),
  ('ORIGEN_PACIENTE', 'CAMPANA', 'Campaña', 70, false),
  ('ORIGEN_PACIENTE', 'OTRO', 'Otro', 80, true),
  ('MOTIVO_CANCELACION', 'ENFERMEDAD', 'Enfermedad', 10, false),
  ('MOTIVO_CANCELACION', 'TRABAJO', 'Trabajo', 20, false),
  ('MOTIVO_CANCELACION', 'ECONOMICO', 'Económico', 30, false),
  ('MOTIVO_CANCELACION', 'OLVIDO', 'Olvido', 40, false),
  ('MOTIVO_CANCELACION', 'TRANSPORTE', 'Transporte', 50, false),
  ('MOTIVO_CANCELACION', 'CLIMA_FUERZA_MAYOR', 'Clima/fuerza mayor', 60, false),
  ('MOTIVO_CANCELACION', 'OTRO', 'Otro', 70, true)
) AS v(catalogo, codigo, nombre, orden, pide);
