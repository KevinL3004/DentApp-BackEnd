-- Acceso cómodo del personal (aditiva): dispositivos de confianza (MFA cada 90 días) y
-- restablecimiento de contraseña por correo. Solo crea tablas nuevas; no toca datos existentes.

-- CreateTable
CREATE TABLE "dispositivos_confianza" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "cliente" "Cliente" NOT NULL,
    "dispositivoId" UUID NOT NULL,
    "descripcion" VARCHAR(100),
    "ultimoUsoEn" TIMESTAMP(3),
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "revocadoEn" TIMESTAMP(3),
    "motivoRevocacion" VARCHAR(40),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "dispositivos_confianza_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "restablecimientos_password" (
    "id" UUID NOT NULL,
    "clinicaId" UUID NOT NULL,
    "usuarioId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "expiraEn" TIMESTAMP(3) NOT NULL,
    "usadoEn" TIMESTAMP(3),
    "creadoEn" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actualizadoEn" TIMESTAMP(3) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "borradoEn" TIMESTAMP(3),

    CONSTRAINT "restablecimientos_password_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dispositivos_confianza_tokenHash_key" ON "dispositivos_confianza"("tokenHash");

-- CreateIndex
CREATE INDEX "dispositivos_confianza_usuarioId_revocadoEn_idx" ON "dispositivos_confianza"("usuarioId", "revocadoEn");

-- CreateIndex
CREATE UNIQUE INDEX "restablecimientos_password_tokenHash_key" ON "restablecimientos_password"("tokenHash");

-- CreateIndex
CREATE INDEX "restablecimientos_password_usuarioId_creadoEn_idx" ON "restablecimientos_password"("usuarioId", "creadoEn");

-- AddForeignKey
ALTER TABLE "dispositivos_confianza" ADD CONSTRAINT "dispositivos_confianza_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispositivos_confianza" ADD CONSTRAINT "dispositivos_confianza_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "restablecimientos_password" ADD CONSTRAINT "restablecimientos_password_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "usuarios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "restablecimientos_password" ADD CONSTRAINT "restablecimientos_password_clinicaId_fkey" FOREIGN KEY ("clinicaId") REFERENCES "clinicas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

