import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import type { CuentaAutenticada, RequestPortal } from '../../auth/auth.tipos';
import { CuentaActual, Portal } from '../../auth/decoradores';
import { limitarLectura, metaPortal } from '../citas/citas-portal.controller';
import { idRuta } from '../uuid-ruta';
import { NotasPortalQuery } from './lecturas.dto';
import { LecturasPortalService } from './lecturas-portal.service';

/** Lecturas del paciente sobre su propio enlace (HU-PP-6/7); `no-store` lo fuerza `app.setup`. */
@Portal()
@Controller('portal/enlaces/:e')
export class LecturasPortalController {
  constructor(
    private readonly lecturas: LecturasPortalService,
    private readonly limite: LimiteUsuarioService,
  ) {}

  @Get('perfil')
  perfil(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Req() req: RequestPortal,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.lecturas.perfil(cuenta, idRuta(e), metaPortal(req));
  }

  @Get('historia')
  historia(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Req() req: RequestPortal,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.lecturas.historiaClinica(cuenta, idRuta(e), metaPortal(req));
  }

  @Get('notas')
  notas(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Query() q: NotasPortalQuery,
    @Req() req: RequestPortal,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.lecturas.notasCompartidas(
      cuenta,
      idRuta(e),
      q.cursor,
      metaPortal(req),
    );
  }

  @Get('estado-cuenta')
  estadoCuenta(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Req() req: RequestPortal,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.lecturas.estadoCuenta(cuenta, idRuta(e), metaPortal(req));
  }

  @Get('archivos/:a/url')
  url(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Param('a') a: string,
    @Req() req: RequestPortal,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.lecturas.urlArchivo(
      cuenta,
      idRuta(e),
      idRuta(a),
      metaPortal(req),
    );
  }

  @Get('planes')
  planes(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Req() req: RequestPortal,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.lecturas.listarPlanes(cuenta, idRuta(e), metaPortal(req));
  }

  @Get('planes/:p')
  plan(
    @CuentaActual() cuenta: CuentaAutenticada,
    @Param('e') e: string,
    @Param('p') p: string,
    @Req() req: RequestPortal,
  ) {
    limitarLectura(this.limite, cuenta);
    return this.lecturas.leerPlan(
      cuenta,
      idRuta(e),
      idRuta(p),
      metaPortal(req),
    );
  }
}
