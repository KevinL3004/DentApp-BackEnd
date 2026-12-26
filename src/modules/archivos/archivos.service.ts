import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, Archivo } from '../../generated/prisma/client';
import { PropositoArchivo } from '../../generated/prisma/enums';
import { PrismaService } from '../../prisma/prisma.service';
import { errorAgenda, noEncontrado } from '../agenda/errores';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { ALMACEN_OBJETOS, type AlmacenObjetos } from './almacen-objetos';
import { ColaImagenes, detectarMime, MAX_BYTES, recodificar } from './imagen';

export interface SubidaImagen {
  clinicaId: string;
  proposito: PropositoArchivo;
  pacienteId?: string | null;
  usuarioId?: string | null;
  cuentaId?: string | null;
  /** Bytes tal como llegaron en la petición (se re-codifican siempre). */
  contenido: Buffer | undefined;
}

export interface MetaAuditoria {
  ip: string | null;
  userAgent: string | null;
  cliente: 'WEB' | 'MOVIL';
}

@Injectable()
export class ArchivosService {
  private readonly cola = new ColaImagenes(2);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
    private readonly config: ConfigService,
    @Inject(ALMACEN_OBJETOS) private readonly almacen: AlmacenObjetos,
  ) {}

  get habilitado(): boolean {
    return this.almacen.habilitado;
  }

  /** 503 si R2 no está configurado (la API arranca igual; solo esta función queda apagada). */
  exigirHabilitado(): void {
    if (!this.almacen.habilitado) {
      throw errorAgenda(
        503,
        'ARCHIVOS_NO_DISPONIBLES',
        'El almacenamiento de archivos no está configurado',
      );
    }
  }

  /**
   * Valida (bytes mágicos), re-codifica (cola de 2, 16 MP), sube a R2 y, en UNA transacción,
   * crea la fila `archivos` (LISTO) y ejecuta `enTx` (p. ej. enlazar la foto al paciente).
   * Si la BD falla, el objeto subido se borra (best effort; el worker purga huérfanos).
   */
  async subirImagen<T>(
    p: SubidaImagen,
    meta: MetaAuditoria,
    enTx: (tx: Prisma.TransactionClient, archivo: Archivo) => Promise<T>,
  ): Promise<{ archivo: Archivo; resultado: T }> {
    this.exigirHabilitado();
    const bruto = p.contenido;
    if (!bruto || bruto.length === 0) {
      throw errorAgenda(422, 'ARCHIVO_REQUERIDO', 'Falta el archivo');
    }
    if (bruto.length > MAX_BYTES) {
      throw errorAgenda(413, 'ARCHIVO_MUY_GRANDE', 'La imagen supera los 5 MB');
    }
    const mime = detectarMime(bruto);
    if (!mime) {
      throw errorAgenda(
        422,
        'ARCHIVO_TIPO_NO_PERMITIDO',
        'Solo se admiten imágenes JPEG o PNG',
      );
    }
    const limpio = await this.cola.ejecutar(() => recodificar(bruto, mime));
    if (limpio.length > MAX_BYTES) {
      throw errorAgenda(413, 'ARCHIVO_MUY_GRANDE', 'La imagen supera los 5 MB');
    }
    const id = randomUUID();
    const clave = `${p.clinicaId}/${p.proposito}/${id}`;
    await this.almacen.poner(clave, limpio, mime);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const archivo = await tx.archivo.create({
          data: {
            id,
            clinicaId: p.clinicaId,
            proposito: p.proposito,
            pacienteId: p.pacienteId ?? null,
            claveObjeto: clave,
            mime,
            bytes: limpio.length,
            sha256: createHash('sha256').update(limpio).digest('hex'),
            subidoPorUsuarioId: p.usuarioId ?? null,
            subidoPorCuentaId: p.cuentaId ?? null,
            estado: 'LISTO',
          },
        });
        const resultado = await enTx(tx, archivo);
        if (p.usuarioId) {
          await this.auditoria.registrar(
            {
              clinicaId: p.clinicaId,
              usuarioId: p.usuarioId,
              accion: 'ARCHIVO_SUBIDO',
              entidad: 'Archivo',
              entidadId: id,
              cambio: { proposito: p.proposito, bytes: limpio.length },
              ...meta,
            },
            tx,
          );
        }
        return { archivo, resultado };
      });
    } catch (e) {
      await this.almacen.borrar(clave).catch(() => undefined);
      throw e;
    }
  }

  /** Archivo listo de ESTA clínica (más el filtro extra del llamador); si no, 404 uniforme. */
  private async buscar(
    clinicaId: string,
    id: string,
    filtro: Prisma.ArchivoWhereInput = {},
  ): Promise<Archivo> {
    const a = await this.prisma.archivo.findFirst({
      where: { id, clinicaId, estado: 'LISTO', borradoEn: null, ...filtro },
    });
    if (!a) throw noEncontrado();
    return a;
  }

  /**
   * URL prefirmada de 5 min. `filtro` permite al portal (B4) exigir `pacienteId`/`proposito`/quién
   * subió (M2: subrecursos por clinicaId + pacienteId del contexto). La URL no se guarda ni se registra.
   */
  async emitirUrl(
    clinicaId: string,
    id: string,
    quien: { usuarioId?: string; cuentaId?: string },
    meta: MetaAuditoria,
    filtro: Prisma.ArchivoWhereInput = {},
  ): Promise<{ url: string; expiraEn: string }> {
    this.exigirHabilitado();
    const a = await this.buscar(clinicaId, id, filtro);
    const ttl = this.config.get<number>('ARCHIVOS_URL_TTL_S', 300);
    const url = await this.almacen.urlFirmada(a.claveObjeto, ttl);
    await this.auditoria.registrar({
      clinicaId,
      usuarioId: quien.usuarioId ?? null,
      cuentaPacienteId: quien.cuentaId ?? null,
      accion: 'ARCHIVO_URL_EMITIDA',
      entidad: 'Archivo',
      entidadId: id,
      cambio: { proposito: a.proposito },
      ...meta,
    });
    return { url, expiraEn: new Date(Date.now() + ttl * 1000).toISOString() };
  }

  /** Respaldo si R2 no devolviera `no-store`: la API transmite el objeto. */
  async abrirContenido(
    clinicaId: string,
    id: string,
    quien: { usuarioId?: string },
    meta: MetaAuditoria,
    filtro: Prisma.ArchivoWhereInput = {},
  ): Promise<{ cuerpo: Buffer; mime: string }> {
    this.exigirHabilitado();
    const a = await this.buscar(clinicaId, id, filtro);
    // Se lee completo (≤ 5 MB) antes de responder: un fallo a mitad de la descarga nunca deja una
    // respuesta parcial ni filtra detalles del almacén (fail secure).
    const cuerpo = await this.leerCompleto(a.claveObjeto);
    await this.auditoria.registrar({
      clinicaId,
      usuarioId: quien.usuarioId ?? null,
      accion: 'ARCHIVO_URL_EMITIDA',
      entidad: 'Archivo',
      entidadId: id,
      cambio: { proposito: a.proposito, via: 'API' },
      ...meta,
    });
    return { cuerpo, mime: a.mime };
  }

  private async leerCompleto(clave: string): Promise<Buffer> {
    try {
      const stream = await this.almacen.leer(clave);
      if (!stream) throw new Error('objeto sin cuerpo');
      const trozos: Buffer[] = [];
      let total = 0;
      for await (const t of stream) {
        const b = Buffer.isBuffer(t) ? t : Buffer.from(t as Uint8Array);
        total += b.length;
        if (total > MAX_BYTES * 2) throw new Error('objeto demasiado grande');
        trozos.push(b);
      }
      return Buffer.concat(trozos);
    } catch {
      throw errorAgenda(
        503,
        'ARCHIVO_NO_DISPONIBLE',
        'El archivo no está disponible por ahora',
      );
    }
  }

  /** Borrado del objeto (p. ej. foto reemplazada). No lanza. */
  async borrarObjeto(clave: string): Promise<void> {
    if (this.almacen.habilitado) {
      await this.almacen.borrar(clave).catch(() => undefined);
    }
  }
}
