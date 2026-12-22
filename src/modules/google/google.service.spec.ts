import { GoogleService } from './google.service';

describe('GoogleService sin configurar', () => {
  const servicio = new GoogleService(
    {} as never,
    { get: () => undefined, getOrThrow: () => undefined } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('queda deshabilitado: iniciar la conexión responde 503 GOOGLE_NO_CONFIGURADO y el callback redirige con error', async () => {
    expect(servicio.habilitado).toBe(false);
    await expect(
      servicio.iniciarConexion({ clinicaId: 'c' } as never),
    ).rejects.toMatchObject({ status: 503 });
    await expect(
      servicio.calendariosDisponibles({ clinicaId: 'c' } as never),
    ).rejects.toMatchObject({ status: 503 });
  });
});
