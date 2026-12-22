import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import {
  MODULE_PATH,
  PATH_METADATA,
  METHOD_METADATA,
} from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { marcasDeRuta } from './decoradores';

export interface RutaRegistrada {
  metodo: string;
  ruta: string;
  marca: 'PUBLICO' | 'PORTAL' | 'ROLES' | 'NINGUNA' | 'MULTIPLE';
  cantidad: number;
}

const METODOS = [
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'ALL',
  'OPTIONS',
  'HEAD',
];
const PREFIJO = '/api/v1';

const unir = (...partes: string[]) =>
  '/' +
  partes
    .flatMap((p) => p.split('/'))
    .filter(Boolean)
    .join('/');

/**
 * Comprueba AL ARRANCAR que toda ruta tiene EXACTAMENTE una marca (`@Public`, `@Portal` o
 * `@Roles(...)`, §2.4.2). Con cero o con dos la aplicación no arranca: así no puede existir una ruta
 * olvidada ni una ruta del portal también abierta al personal.
 */
@Injectable()
export class VerificadorRutas implements OnApplicationBootstrap {
  constructor(
    private readonly modulos: ModulesContainer,
    private readonly reflector: Reflector,
  ) {}

  onApplicationBootstrap() {
    const malas = this.rutas().filter((r) => r.cantidad !== 1);
    if (malas.length > 0) {
      throw new Error(
        'Rutas sin exactamente una marca (@Public/@Portal/@Roles): ' +
          malas.map((r) => `${r.metodo} ${r.ruta} [${r.marca}]`).join('; '),
      );
    }
  }

  /** Todas las rutas HTTP registradas con su marca efectiva (también las usa el e2e de la matriz). */
  rutas(): RutaRegistrada[] {
    const salida: RutaRegistrada[] = [];
    for (const modulo of this.modulos.values()) {
      for (const wrapper of modulo.controllers.values()) {
        const clase = wrapper.metatype;
        if (!clase) continue;
        const base = this.reflector.get<string | string[]>(
          PATH_METADATA,
          clase,
        );
        if (base === undefined) continue;
        const prefijoModulo =
          (Reflect.getMetadata(MODULE_PATH + modulo.id, clase) as
            string | undefined) ?? '';
        const proto = clase.prototype as Record<string, unknown>;
        for (const nombre of Object.getOwnPropertyNames(proto)) {
          const handler = proto[nombre];
          if (typeof handler !== 'function') continue;
          const metodoNum = this.reflector.get<number | undefined>(
            METHOD_METADATA,
            handler,
          );
          if (metodoNum === undefined) continue;
          const rutaMetodo =
            this.reflector.get<string>(PATH_METADATA, handler) ?? '';
          const marcas = marcasDeRuta(this.reflector, handler, clase);
          const baseTxt = Array.isArray(base) ? base[0] : base;
          salida.push({
            metodo: METODOS[metodoNum] ?? String(metodoNum),
            ruta: unir(PREFIJO, prefijoModulo, baseTxt, rutaMetodo),
            marca:
              marcas.cantidad === 0
                ? 'NINGUNA'
                : marcas.cantidad > 1
                  ? 'MULTIPLE'
                  : marcas.publico
                    ? 'PUBLICO'
                    : marcas.portal
                      ? 'PORTAL'
                      : 'ROLES',
            cantidad: marcas.cantidad,
          });
        }
      }
    }
    return salida;
  }
}
