import { Injectable } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client';
import { bloquearClinica } from '../../../common/bloquear-clinica';
import { hashOperacion } from '../../../common/hash-canonico';
import { PrismaService } from '../../../prisma/prisma.service';
import { conReintento, DISPOSITIVO_NULO } from '../../agenda/comando';
import { errorAgenda } from '../../agenda/errores';

export interface IdsPortal {
  citas?: string[];
  cargos?: string[];
}

/**
 * Idempotencia y candado de clínica para los comandos de una CUENTA de paciente (misma mecánica que
 * `ComandosService`, que es solo para personal). La operación se guarda en `sync_operaciones` con
 * `usuarioId = cuentaPacienteId` y el dispositivo nulo; reenviar el mismo `opId` con el mismo
 * contenido devuelve el resultado original, con otro contenido → 409 `OP_ID_EN_USO`.
 */
@Injectable()
export class ComandoPortalService {
  constructor(private readonly prisma: PrismaService) {}

  ejecutar(
    p: {
      clinicaId: string;
      cuentaId: string;
      tipo: string;
      opId: string;
      entidadId: string;
      datos: Record<string, unknown>;
    },
    aplicar: (tx: Prisma.TransactionClient) => Promise<IdsPortal>,
    /**
     * Se llama una sola vez, solo si la operación es nueva (tras descartar el reenvío idempotente y antes
     * de `aplicar`): aquí se consume el cupo del limitador, para que reintentar el mismo `opId` no lo gaste.
     */
    antesDeAplicar?: () => void,
  ): Promise<{ ids: IdsPortal; repetida: boolean }> {
    let cupoConsumido = false;
    const hash = hashOperacion({
      tipo: p.tipo,
      entidadId: p.entidadId,
      datos: p.datos,
    });
    return conReintento(() =>
      this.prisma.$transaction(
        async (tx) => {
          await bloquearClinica(tx, p.clinicaId);
          const previa = await tx.syncOperacion.findUnique({
            where: {
              clinicaId_usuarioId_dispositivoId_opId: {
                clinicaId: p.clinicaId,
                usuarioId: p.cuentaId,
                dispositivoId: DISPOSITIVO_NULO,
                opId: p.opId,
              },
            },
          });
          if (previa) {
            if (previa.hash !== hash) {
              throw errorAgenda(
                409,
                'OP_ID_EN_USO',
                'El opId ya se usó con otro contenido',
              );
            }
            return {
              ids: previa.respuesta as unknown as IdsPortal,
              repetida: true,
            };
          }
          if (antesDeAplicar && !cupoConsumido) {
            cupoConsumido = true;
            antesDeAplicar();
          }
          const ids = await aplicar(tx);
          await tx.syncOperacion.create({
            data: {
              clinicaId: p.clinicaId,
              usuarioId: p.cuentaId,
              dispositivoId: DISPOSITIVO_NULO,
              opId: p.opId,
              hash,
              tipo: p.tipo.slice(0, 40),
              entidadId: p.entidadId,
              resultado: 'APLICADA',
              respuesta: ids as unknown as Prisma.InputJsonValue,
            },
          });
          return { ids, repetida: false };
        },
        { maxWait: 5000, timeout: 20000 },
      ),
    );
  }
}
