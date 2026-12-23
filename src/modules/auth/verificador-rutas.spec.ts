import { Controller, Get } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { Rol } from '../../generated/prisma/enums';
import { Portal, Public, Roles } from './decoradores';
import { VerificadorRutas } from './verificador-rutas';

function verificador(...controladores: Array<new () => object>) {
  const modulos = new Map([
    [
      'm',
      {
        id: 'm',
        controllers: new Map(controladores.map((c) => [c, { metatype: c }])),
      },
    ],
  ]) as unknown as ModulesContainer;
  return new VerificadorRutas(modulos, new Reflector());
}

@Controller('ok')
class Correcto {
  @Public() @Get('a') a() {}
  @Portal() @Get('b') b() {}
  @Roles(Rol.DOCTOR) @Get('c') c() {}
}

@Portal()
@Controller('portal')
class ClasePortalConPublico {
  @Public() @Get('login') login() {}
  @Get('cuenta') cuenta() {}
}

@Controller('mal')
class SinMarca {
  @Get('x') x() {}
}

@Controller('mal2')
class DosMarcas {
  @Portal() @Roles(Rol.DOCTOR) @Get('x') x() {}
}

@Controller('mal3')
class RolesVacio {
  @Roles() @Get('x') x() {}
}

describe('VerificadorRutas (arranque)', () => {
  it('acepta rutas con exactamente una marca, y la del método manda sobre la de la clase', () => {
    const v = verificador(Correcto, ClasePortalConPublico);
    expect(() => v.onApplicationBootstrap()).not.toThrow();
    const marcas = Object.fromEntries(v.rutas().map((r) => [r.ruta, r.marca]));
    expect(marcas).toMatchObject({
      '/api/v1/ok/a': 'PUBLICO',
      '/api/v1/ok/b': 'PORTAL',
      '/api/v1/ok/c': 'ROLES',
      '/api/v1/portal/login': 'PUBLICO',
      '/api/v1/portal/cuenta': 'PORTAL',
    });
  });

  it.each([
    ['sin marca', SinMarca],
    ['dos marcas', DosMarcas],
    ['@Roles() vacío', RolesVacio],
  ])('la app no arranca con una ruta %s', (_n, clase) => {
    expect(() => verificador(clase).onApplicationBootstrap()).toThrow(
      /exactamente una marca/,
    );
  });
});
