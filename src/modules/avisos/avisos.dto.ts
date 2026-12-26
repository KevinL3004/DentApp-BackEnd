import { ArrayMaxSize, ArrayMinSize, IsArray, IsUUID } from 'class-validator';

/** `POST /portal/notificaciones/leidas`: hasta 100 ids por llamada (la lista trae como mucho 100). */
export class MarcarLeidasDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  ids!: string[];
}
