import { IsOptional, IsString, MaxLength } from 'class-validator';

export class NotasPortalQuery {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}
