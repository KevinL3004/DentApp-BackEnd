-- Lanzamiento B0 (3/5) plan_enums: valores nuevos de enum. SEPARADA de plan_cuenta porque un valor de enum
-- recién creado no se puede usar en la misma transacción. No tiene rollback (PostgreSQL no admite DROP VALUE): son inofensivos.

-- AlterEnum
ALTER TYPE "MedioContacto" ADD VALUE 'PORTAL';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "OrigenCargo" ADD VALUE 'PLAN_TRATAMIENTO';

ALTER TYPE "OrigenCargo" ADD VALUE 'RESERVA_PORTAL';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TipoCargo" ADD VALUE 'TRATAMIENTO';

ALTER TYPE "TipoCargo" ADD VALUE 'RESERVA';

-- AlterEnum
ALTER TYPE "TipoCatalogo" ADD VALUE 'MOTIVO_RECHAZO_PLAN';
