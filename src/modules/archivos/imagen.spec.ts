import sharp from 'sharp';
import { ColaImagenes, detectarMime, recodificar } from './imagen';

const png = () =>
  sharp({
    create: { width: 20, height: 10, channels: 3, background: '#f00' },
  })
    .png()
    .toBuffer();

describe('imagen', () => {
  it('detecta JPEG y PNG por bytes mágicos y rechaza PDF o texto', async () => {
    expect(detectarMime(await png())).toBe('image/png');
    expect(
      detectarMime(
        await sharp(await png())
          .jpeg()
          .toBuffer(),
      ),
    ).toBe('image/jpeg');
    expect(detectarMime(Buffer.from('%PDF-1.7'))).toBeNull();
    expect(detectarMime(Buffer.from('GIF89a'))).toBeNull();
  });

  it('re-codifica y elimina los metadatos EXIF', async () => {
    const conExif = await sharp(await png())
      .withExif({ IFD0: { Copyright: 'privado' } })
      .jpeg()
      .toBuffer();
    expect((await sharp(conExif).metadata()).exif).toBeDefined();
    const limpio = await recodificar(conExif, 'image/jpeg');
    expect((await sharp(limpio).metadata()).exif).toBeUndefined();
    expect(detectarMime(limpio)).toBe('image/jpeg');
  });

  it('rechaza una imagen corrupta con 422', async () => {
    const corrupta = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('basura'),
    ]);
    await expect(recodificar(corrupta, 'image/png')).rejects.toMatchObject({
      status: 422,
    });
  });

  it('la cola ejecuta de uno en uno y rechaza el 3.º con 429', async () => {
    const cola = new ColaImagenes(2);
    const orden: string[] = [];
    let libera!: () => void;
    const bloqueo = new Promise<void>((r) => (libera = r));
    const a = cola.ejecutar(async () => {
      orden.push('a1');
      await bloqueo;
      orden.push('a2');
    });
    const b = cola.ejecutar(() => {
      orden.push('b');
      return Promise.resolve();
    });
    await expect(cola.ejecutar(() => Promise.resolve())).rejects.toMatchObject({
      status: 429,
    });
    libera();
    await Promise.all([a, b]);
    expect(orden).toEqual(['a1', 'a2', 'b']);
    await expect(cola.ejecutar(() => Promise.resolve(7))).resolves.toBe(7);
  });
});
