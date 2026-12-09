-- Agenda: endurecimiento tras las revisiones (aditiva; no modifica la migración 20261207000000_agenda).
-- Rollback manual: ver docs/runbook-agenda.md (se borran estos índices, FKs y CHECK y la columna ultimoCursorPull).

-- AlterTable
ALTER TABLE "dispositivos_sync" ADD COLUMN     "ultimoCursorPull" VARCHAR(60);

-- CreateIndex
CREATE INDEX "bloqueos_clinicaId_fin_idx" ON "bloqueos"("clinicaId", "fin");

-- CreateIndex
CREATE INDEX "cargos_clinicaId_citaId_idx" ON "cargos"("clinicaId", "citaId");

-- CreateIndex
CREATE INDEX "citas_activas_inicio_idx" ON "citas"("clinicaId", "inicio") WHERE (("estado" = 'AGENDADA' OR "estado" = 'CONFIRMADA') AND "borradoEn" IS NULL);

-- CreateIndex
CREATE INDEX "pagos_clinicaId_cargoId_idx" ON "pagos"("clinicaId", "cargoId");

-- AddForeignKey
ALTER TABLE "horarios_atencion" ADD CONSTRAINT "horarios_atencion_doctorId_clinicaId_fkey" FOREIGN KEY ("doctorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bloqueos" ADD CONSTRAINT "bloqueos_doctorId_clinicaId_fkey" FOREIGN KEY ("doctorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bloqueos" ADD CONSTRAINT "bloqueos_creadoPorId_clinicaId_fkey" FOREIGN KEY ("creadoPorId", "clinicaId") REFERENCES "usuarios"("id", "clinicaId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Minutos exactos: la API ya lo exige; la BD lo garantiza (los índices por rango asumen segundos = 0).
ALTER TABLE citas ADD CONSTRAINT citas_minuto_ck CHECK (date_trunc('minute', "inicio") = "inicio");
ALTER TABLE bloqueos ADD CONSTRAINT bloqueos_minuto_ck
  CHECK (date_trunc('minute', "inicio") = "inicio" AND date_trunc('minute', "fin") = "fin");

-- Referencia de pago no vacía (antes bastaba con IS NOT NULL: aceptaba "" y "   ").
ALTER TABLE pagos DROP CONSTRAINT pagos_referencia_ck;
ALTER TABLE pagos ADD CONSTRAINT pagos_referencia_ck
  CHECK ("medio" = 'EFECTIVO' OR length(trim("referencia")) > 0);
