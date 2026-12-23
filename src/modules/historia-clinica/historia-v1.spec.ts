import {
  calcularAlertasAuto,
  CLAVES_MANUALES,
  materializarAlertas,
  validarHistoriaV1,
} from './historia-v1';

const si = { respuesta: 'SI' };

describe('historia v1: validación con lista blanca estricta', () => {
  it('acepta una historia parcial válida', () => {
    expect(
      validarHistoriaV1({
        motivo: { motivoConsulta: 'Dolor' },
        antecedentesMedicos: { diabetes: { respuesta: 'NO' } },
        medicamentos: { lista: [{ nombre: 'X', dosis: '1', frecuencia: '1' }] },
      }),
    ).toEqual([]);
  });

  it('rechaza claves desconocidas a cualquier profundidad, sin eco del valor', () => {
    const e = validarHistoriaV1({
      extra: 1,
      alergias: { latex: { respuesta: 'SI', raro: 'secreto-clinico' } },
    });
    expect(e.map((x) => x.ruta).sort()).toEqual([
      'alergias.latex.raro',
      'extra',
    ]);
    expect(JSON.stringify(e)).not.toContain('secreto-clinico');
  });

  it('rechaza __proto__, tipos y rangos inválidos', () => {
    const e = validarHistoriaV1(
      JSON.parse('{"__proto__":{"x":1},"habitos":{"cepilladosDia":99}}'),
    );
    expect(e.map((x) => x.ruta)).toEqual(
      expect.arrayContaining(['__proto__', 'habitos.cepilladosDia']),
    );
    expect(validarHistoriaV1({ motivo: { motivoConsulta: 5 } })[0].motivo).toBe(
      'TIPO',
    );
    expect(
      validarHistoriaV1({ motivo: { motivoConsulta: 'x'.repeat(501) } })[0]
        .motivo,
    ).toBe('RANGO');
    expect(validarHistoriaV1([])).toHaveLength(1);
  });

  it('limita la lista de medicamentos', () => {
    const lista = Array.from({ length: 31 }, () => ({ nombre: 'a' }));
    expect(validarHistoriaV1({ medicamentos: { lista } })).toHaveLength(1);
  });
});

describe('alertas automáticas (PE-08c)', () => {
  it('marca las reglas del criterio y solo ellas', () => {
    const claves = calcularAlertasAuto({
      antecedentesMedicos: {
        diabetes: si,
        epilepsia: si,
        hipertension: si,
        embarazo: { estado: 'SI' },
      },
      alergias: { penicilina: si, latex: { respuesta: 'NO' } },
      medicamentos: { anticoagulantes: true, corticoides: true },
    }).map((a) => a.clave);
    expect(claves.sort()).toEqual(
      [
        'ALERGIA_ANTIBIOTICOS',
        'ANTICOAGULANTES',
        'DIABETES',
        'EMBARAZO',
        'EPILEPSIA',
      ].sort(),
    );
  });

  it('las automáticas son visibles al paciente; las manuales no, salvo marca', () => {
    const r = materializarAlertas({}, [], {
      agregar: [
        { clave: 'antecedentesMedicos.hipertension' },
        { clave: 'antecedentesMedicos.tiroides', visiblePaciente: true },
      ],
    });
    expect(r).toEqual([
      {
        clave: 'antecedentesMedicos.hipertension',
        origen: 'MANUAL',
        visiblePaciente: false,
      },
      {
        clave: 'antecedentesMedicos.tiroides',
        origen: 'MANUAL',
        visiblePaciente: true,
      },
    ]);
  });

  it('conserva manuales previas, las quita a pedido y recalcula las auto', () => {
    const previas = [
      {
        clave: 'antecedentesMedicos.tiroides',
        origen: 'MANUAL',
        visiblePaciente: true,
      },
      { clave: 'ALERGIA_LATEX', origen: 'AUTO', visiblePaciente: true },
    ];
    const r = materializarAlertas({}, previas, {});
    expect(r.map((a) => a.clave)).toEqual(['antecedentesMedicos.tiroides']);
    expect(
      materializarAlertas({}, previas, {
        quitar: ['antecedentesMedicos.tiroides'],
      }),
    ).toEqual([]);
  });

  it('el conjunto de claves manuales es cerrado', () => {
    expect(CLAVES_MANUALES.has('antecedentesMedicos.otra')).toBe(true);
    expect(CLAVES_MANUALES.has('motivo.motivoConsulta')).toBe(false);
    expect(CLAVES_MANUALES.has('texto libre')).toBe(false);
  });
});
