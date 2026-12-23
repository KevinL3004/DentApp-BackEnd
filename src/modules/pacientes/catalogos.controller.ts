import { Controller, Get } from '@nestjs/common';
import { PERSONAL } from '../agenda/permisos';
import { Roles } from '../auth/decoradores';
import { MUNICIPIOS } from './municipios';

/** Catálogos fijos. El acceso público del portal lo habilita B3/B4 con la marca de ruta del portal. */
@Controller('catalogos')
export class CatalogosController {
  @Get('municipios')
  @Roles(...PERSONAL)
  municipios() {
    return MUNICIPIOS;
  }
}
