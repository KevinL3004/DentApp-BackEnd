import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { centavosATexto, decimalACentavos, montoACentavos } from './dinero';
import { canonico, hashOperacion, SobreOperacion } from './hash-canonico';
import { cargoIdDeOp, esUuidV4, uuidv5 } from './uuid';

interface Vectores {
  uuidv5: { namespace: string; nombre: string; esperado: string }[];
  hashOperacion: {
    operacion: SobreOperacion;
    canonico: string;
    sha256: string;
  }[];
}
const v = JSON.parse(
  readFileSync(join(__dirname, '../../docs/agenda/sync-vectores.json'), 'utf8'),
) as Vectores;

describe('vectores compartidos', () => {
  it.each(v.uuidv5)('uuidv5 %j', (c) => {
    expect(uuidv5(c.namespace, c.nombre)).toBe(c.esperado);
  });
  it('cargoIdDeOp usa el nombre "cargo"', () => {
    expect(cargoIdDeOp('11111111-1111-4111-8111-111111111111')).toBe(
      '39f2b6b1-5dca-56b0-989e-3d6b86496da8',
    );
  });
  it.each(v.hashOperacion)('hash canónico', (c) => {
    expect(canonico({ ...c.operacion })).toBe(c.canonico);
    expect(hashOperacion(c.operacion)).toBe(c.sha256);
  });
  it('omite claves indefinidas y normaliza ausentes a null/false', () => {
    const a = hashOperacion({
      tipo: 'X',
      entidadId: 'e',
      datos: { a: 1, b: undefined },
    });
    const b = hashOperacion({
      tipo: 'X',
      entidadId: 'e',
      versionEsperada: null,
      realizadaEn: null,
      sinRed: false,
      cursorBase: null,
      datos: { a: 1 },
    });
    expect(a).toBe(b);
  });
});

describe('dinero y ids', () => {
  it('parsea montos sin float', () => {
    expect(montoACentavos('200')).toBe(20000);
    expect(montoACentavos('0.05')).toBe(5);
    expect(centavosATexto(-1250)).toBe('-12.50');
    expect(decimalACentavos('99.9')).toBe(9990);
  });
  it.each(['1.5', '-1', '1e3', '', '12345678901', 20, '1,00'])(
    'rechaza %p',
    (x) => {
      expect(() => montoACentavos(x)).toThrow();
    },
  );
  it('respeta el máximo', () => {
    expect(() => montoACentavos('20000.01', 2_000_000)).toThrow();
    expect(montoACentavos('20000.00', 2_000_000)).toBe(2_000_000);
  });
  it('valida UUID v4', () => {
    expect(esUuidV4('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(esUuidV4('11111111-1111-1111-8111-111111111111')).toBe(false);
  });
});
