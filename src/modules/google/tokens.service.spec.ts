import { randomBytes } from 'node:crypto';
import { ErrorGoogle } from './google-api';
import { aadGoogle, GoogleTokens } from './tokens.service';

const llave = randomBytes(32).toString('base64');
const anterior = randomBytes(32).toString('base64');
const cfg = (v: Record<string, unknown>) => ({
  getOrThrow: (k: string) => v[k],
  get: (k: string) => v[k],
});
const crear = (
  v: Record<string, unknown>,
  api: unknown = {},
  prisma: unknown = {},
  auditoria: unknown = {},
) =>
  new GoogleTokens(
    prisma as never,
    cfg(v) as never,
    auditoria as never,
    api as never,
  );

describe('GoogleTokens: cifrado en reposo', () => {
  it('cifra con AAD de clínica y conexión: no descifra en otra clínica ni en otra conexión', () => {
    const t = crear({ GOOGLE_TOKEN_KEY: llave, GOOGLE_TOKEN_KEY_VERSION: 1 });
    const c = t.cifrar('clinica-1', 'conexion-1', 'refresh-secreto');
    expect(c.refreshTokenCifrado).not.toContain('refresh-secreto');
    expect(c.llaveVersion).toBe(1);
    const base = { id: 'conexion-1', clinicaId: 'clinica-1', ...c };
    expect(t.descifrar(base)).toBe('refresh-secreto');
    expect(() => t.descifrar({ ...base, clinicaId: 'clinica-2' })).toThrow();
    expect(() => t.descifrar({ ...base, id: 'conexion-2' })).toThrow();
    expect(aadGoogle('a', 'b')).toBe('google:a:b');
  });

  it('rotación: lo cifrado con la llave anterior se lee con GOOGLE_TOKEN_KEY_ANTERIOR', () => {
    const vieja = crear({
      GOOGLE_TOKEN_KEY: anterior,
      GOOGLE_TOKEN_KEY_VERSION: 1,
    });
    const c = vieja.cifrar('c', 'x', 'rt');
    const nueva = crear({
      GOOGLE_TOKEN_KEY: llave,
      GOOGLE_TOKEN_KEY_VERSION: 2,
      GOOGLE_TOKEN_KEY_ANTERIOR: anterior,
    });
    expect(nueva.descifrar({ id: 'x', clinicaId: 'c', ...c })).toBe('rt');
    const sinAnterior = crear({
      GOOGLE_TOKEN_KEY: llave,
      GOOGLE_TOKEN_KEY_VERSION: 2,
    });
    expect(() =>
      sinAnterior.descifrar({ id: 'x', clinicaId: 'c', ...c }),
    ).toThrow();
  });

  it('el access token se reutiliza hasta 60 s antes de caducar; invalid_grant marca la conexión REVOCADA y se audita', async () => {
    const refrescar = jest
      .fn()
      .mockResolvedValue({ accessToken: 'AT', expiraEnS: 3600 });
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const registrar = jest.fn().mockResolvedValue(undefined);
    const t = crear(
      { GOOGLE_TOKEN_KEY: llave, GOOGLE_TOKEN_KEY_VERSION: 1 },
      { refrescar },
      { googleConexion: { updateMany, update: jest.fn() } },
      { registrar },
    );
    const c = { id: 'x', clinicaId: 'c', ...t.cifrar('c', 'x', 'rt') };
    expect(await t.accessToken(c)).toBe('AT');
    expect(await t.accessToken(c)).toBe('AT');
    expect(refrescar).toHaveBeenCalledTimes(1);
    t.olvidar('x');
    refrescar.mockRejectedValueOnce(new ErrorGoogle('INVALID_GRANT', 400));
    await expect(t.accessToken(c)).rejects.toMatchObject({
      tipo: 'INVALID_GRANT',
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'x', estado: 'ACTIVA' },
      data: { estado: 'REVOCADA' },
    });
    expect(registrar).toHaveBeenCalledWith(
      expect.objectContaining({
        accion: 'GOOGLE_PERMISO_REVOCADO',
        usuarioId: null,
      }),
    );
    expect(JSON.stringify(registrar.mock.calls)).not.toMatch(/rt|AT/);
  });
});
