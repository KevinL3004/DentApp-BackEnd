import { ConfigService } from '@nestjs/config';
import { LimiteUsuarioService } from '../../../common/limite-usuario.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuditoriaService } from '../../auditoria/auditoria.service';
import { ArgonLimitadoService } from './argon-limitado.service';
import { RegistroPortalDto } from './registro.dto';
import { RegistroService } from './registro.service';

/**
 * Auditoría final (DoS del registro): la cuota se comprueba ANTES de Argon2 para que las peticiones
 * fuera de cuota no ocupen el semáforo que comparte con el login del portal.
 */
describe('RegistroService.registrar: cuota antes de Argon2', () => {
  const clinica = {
    id: 'c1',
    nombre: 'Clínica',
    logoUrl: null,
    zonaHoraria: 'America/Guatemala',
  };
  let hash: jest.Mock;
  let registrarAuditoria: jest.Mock;
  let servicio: RegistroService;
  let crearSolicitud: jest.SpyInstance;

  const dto = (celular = '+50255551234'): RegistroPortalDto => ({
    clinicaSlug: 'clinica-uno',
    nombres: 'Carla',
    apellidos: 'Mendez',
    fechaNacimiento: '1992-03-04',
    celular,
    password: 'caballo-azul-reloj-nube',
    terminosVersion: '1',
    privacidadVersion: '1',
  });

  beforeEach(() => {
    hash = jest.fn().mockResolvedValue('hash');
    registrarAuditoria = jest.fn().mockResolvedValue(undefined);
    const prisma = {
      clinica: { findFirst: jest.fn().mockResolvedValue(clinica) },
    } as unknown as PrismaService;
    const config = {
      getOrThrow: () => '1',
    } as unknown as ConfigService;
    servicio = new RegistroService(
      prisma,
      config,
      { hash } as unknown as ArgonLimitadoService,
      { registrar: registrarAuditoria } as unknown as AuditoriaService,
      new LimiteUsuarioService(),
    );
    crearSolicitud = jest
      .spyOn(
        servicio as unknown as { crearSolicitud: () => Promise<void> },
        'crearSolicitud',
      )
      .mockResolvedValue(undefined);
  });

  it('dentro de cuota calcula Argon2 y crea la solicitud', async () => {
    await expect(
      servicio.registrar(dto(), { ip: '10.0.0.1' }),
    ).resolves.toEqual({ estado: 'EN_REVISION' });
    expect(hash).toHaveBeenCalledTimes(1);
    expect(crearSolicitud).toHaveBeenCalledTimes(1);
  });

  it('con la cuota por IP agotada responde el mismo 202 sin llamar a Argon2', async () => {
    const ip = '10.0.0.2';
    for (let i = 0; i < 5; i++) {
      await servicio.registrar(dto(`+5025555${String(1000 + i)}`), { ip });
    }
    expect(hash).toHaveBeenCalledTimes(5);
    hash.mockClear();
    crearSolicitud.mockClear();

    const r = await servicio.registrar(dto('+50255559999'), { ip });
    expect(r).toEqual({ estado: 'EN_REVISION' });
    expect(hash).not.toHaveBeenCalled();
    expect(crearSolicitud).not.toHaveBeenCalled();
    expect(registrarAuditoria).toHaveBeenLastCalledWith(
      expect.objectContaining({ accion: 'PORTAL_REGISTRO_RECHAZADO' }),
    );
  });

  it('con la cuota por (celular, IP) agotada tampoco llama a Argon2', async () => {
    const ip = '10.0.0.3';
    for (let i = 0; i < 3; i++) await servicio.registrar(dto(), { ip });
    hash.mockClear();
    await servicio.registrar(dto(), { ip });
    expect(hash).not.toHaveBeenCalled();
  });

  it('dentro de cuota con slug inexistente sigue calculando Argon2 (mismo coste) y no crea nada', async () => {
    (
      servicio as unknown as {
        prisma: { clinica: { findFirst: jest.Mock } };
      }
    ).prisma.clinica.findFirst.mockResolvedValue(null);
    await servicio.registrar(dto(), { ip: '10.0.0.4' });
    expect(hash).toHaveBeenCalledTimes(1);
    expect(crearSolicitud).not.toHaveBeenCalled();
  });
});
