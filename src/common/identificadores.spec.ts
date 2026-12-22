import {
  celularParcial,
  hmacDominio,
  interpretarIdentificador,
  normalizarCelular,
  normalizarCorreoAcceso,
  truncarIp,
} from './identificadores';

describe('identificadores', () => {
  it('normaliza celulares con y sin prefijo', () => {
    expect(normalizarCelular('5555 1234')).toBe('+50255551234');
    expect(normalizarCelular('+502-5555-1234')).toBe('+50255551234');
    expect(normalizarCelular('+50255551234')).toBe('+50255551234');
  });
  it('rechaza celulares inválidos', () => {
    expect(normalizarCelular('1234567')).toBeNull();
    expect(normalizarCelular('+5015555123')).toBeNull();
    expect(normalizarCelular('abc')).toBeNull();
  });
  it('normaliza correos', () => {
    expect(normalizarCorreoAcceso('  Ana@Correo.GT ')).toBe('ana@correo.gt');
    expect(normalizarCorreoAcceso('sin-arroba')).toBeNull();
  });
  it('interpreta el identificador del login', () => {
    expect(interpretarIdentificador('A@b.co')).toEqual({
      tipo: 'CORREO',
      valor: 'a@b.co',
    });
    expect(interpretarIdentificador('55551234')).toEqual({
      tipo: 'CELULAR',
      valor: '+50255551234',
    });
    expect(interpretarIdentificador('x')).toBeNull();
  });
  it('oculta el celular', () => {
    expect(celularParcial('+50255551234')).toBe('+502 ****-1234');
    expect(celularParcial(null)).toBeNull();
  });
  it('hmac depende del dominio y es estable', () => {
    const k = Buffer.alloc(32, 7).toString('base64');
    expect(hmacDominio(k, 'a', 'x')).toBe(hmacDominio(k, 'a', 'x'));
    expect(hmacDominio(k, 'a', 'x')).not.toBe(hmacDominio(k, 'b', 'x'));
  });
  it('trunca IPs', () => {
    expect(truncarIp('10.1.2.3')).toBe('10.1.2.0');
    expect(truncarIp('::ffff:10.1.2.3')).toBe('10.1.2.0');
    expect(truncarIp('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1::');
    expect(truncarIp(null)).toBeNull();
  });
});
