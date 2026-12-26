import {
  citaSinPago,
  estadoTutor,
  notificacionVisible,
  planDebeVencer,
  solicitudCaducada,
  solicitudVencida72h,
} from './avisos-reglas';

const H = 3_600_000;
const D = 24 * H;
const ZONA = 'America/Guatemala'; // UTC−6, sin horario de verano

describe('citaSinPago (PP-28, RN-PP-06: aviso a 24 h o de inmediato)', () => {
  const ahora = new Date('2026-12-25T15:00:00.000Z');

  it('a exactamente 24 h del inicio ya avisa', () => {
    expect(citaSinPago(new Date(ahora.getTime() + 24 * H), ahora)).toBe(true);
  });

  it('a más de 24 h todavía no avisa', () => {
    expect(
      citaSinPago(new Date(ahora.getTime() + 24 * H + 60_000), ahora),
    ).toBe(false);
  });

  it('apartada con menos de 24 h: avisa de inmediato', () => {
    expect(citaSinPago(new Date(ahora.getTime() + 2 * H), ahora)).toBe(true);
  });

  it('ya pasada y sin resolver: sigue avisando (nunca se cancela sola)', () => {
    expect(citaSinPago(new Date(ahora.getTime() - 3 * D), ahora)).toBe(true);
  });
});

describe('solicitudVencida72h (marca de la bandeja)', () => {
  const ahora = new Date('2026-12-25T15:00:00.000Z');
  it('a las 72 h exactas se marca; antes no', () => {
    expect(solicitudVencida72h(new Date(ahora.getTime() - 72 * H), ahora)).toBe(
      true,
    );
    expect(
      solicitudVencida72h(new Date(ahora.getTime() - 72 * H + 1), ahora),
    ).toBe(false);
  });
});

describe('solicitudCaducada (worker: PENDIENTE de más de 30 días → VENCIDA)', () => {
  const ahora = new Date('2026-12-25T15:00:00.000Z');
  it('más de 30 días caduca; 30 días exactos todavía no', () => {
    expect(
      solicitudCaducada(new Date(ahora.getTime() - 30 * D - 1), ahora),
    ).toBe(true);
    expect(solicitudCaducada(new Date(ahora.getTime() - 30 * D), ahora)).toBe(
      false,
    );
  });
});

describe('estadoTutor (PP-38: aviso 30 días antes y fin del acceso a los 18)', () => {
  // Cumple 18 el 2027-01-20 (fecha de calendario en la zona de la clínica).
  const nacimiento = new Date('2009-01-20T00:00:00.000Z');
  const local = (iso: string) => new Date(`${iso}T12:00:00-06:00`).getTime();

  it('a más de 30 días del cumpleaños sigue siendo MENOR', () => {
    expect(estadoTutor(nacimiento, ZONA, local('2026-12-20'))).toBe('MENOR');
  });

  it('a 30 días o menos pasa a POR_CUMPLIR', () => {
    expect(estadoTutor(nacimiento, ZONA, local('2026-12-21'))).toBe(
      'POR_CUMPLIR',
    );
    expect(estadoTutor(nacimiento, ZONA, local('2027-01-19'))).toBe(
      'POR_CUMPLIR',
    );
  });

  it('el día que cumple 18 en la zona de la clínica es MAYOR', () => {
    expect(estadoTutor(nacimiento, ZONA, local('2027-01-20'))).toBe('MAYOR');
    // 2027-01-20 02:00 UTC todavía es 19 de enero en Guatemala.
    expect(
      estadoTutor(nacimiento, ZONA, Date.parse('2027-01-20T02:00:00Z')),
    ).toBe('POR_CUMPLIR');
  });

  it('sin fecha de nacimiento no decide nada (el contexto del portal ya niega el acceso)', () => {
    expect(estadoTutor(null, ZONA, local('2027-01-20'))).toBe('SIN_FECHA');
  });
});

describe('planDebeVencer (PT-10, RN-PT-04: 6 meses desde max(atendida, creación, reactivación))', () => {
  const base = {
    estado: 'ACEPTADO' as const,
    tienePendientes: true,
    creadoEn: new Date('2026-01-10T15:00:00.000Z'),
    reactivadoEn: null,
  };

  it('vence a los 6 meses de la creación si no hubo citas atendidas', () => {
    expect(
      planDebeVencer(base, null, new Date('2026-07-10T15:00:00.000Z')),
    ).toBe(true);
    expect(
      planDebeVencer(base, null, new Date('2026-07-10T14:59:59.000Z')),
    ).toBe(false);
  });

  it('una cita ATENDIDA posterior mueve la base', () => {
    expect(
      planDebeVencer(
        base,
        new Date('2026-05-01T15:00:00.000Z'),
        new Date('2026-08-01T15:00:00.000Z'),
      ),
    ).toBe(false);
  });

  it('un plan reactivado cuenta desde la reactivación (no vence de inmediato)', () => {
    expect(
      planDebeVencer(
        {
          ...base,
          estado: 'PROPUESTO',
          reactivadoEn: new Date('2026-12-01T15:00:00.000Z'),
        },
        null,
        new Date('2026-12-25T15:00:00.000Z'),
      ),
    ).toBe(false);
  });

  it('sin líneas pendientes, o en otro estado, nunca vence', () => {
    const tarde = new Date('2027-06-01T15:00:00.000Z');
    expect(
      planDebeVencer({ ...base, tienePendientes: false }, null, tarde),
    ).toBe(false);
    for (const estado of ['RECHAZADO', 'VENCIDO', 'COMPLETADO'] as const) {
      expect(planDebeVencer({ ...base, estado }, null, tarde)).toBe(false);
    }
  });
});

describe('notificacionVisible (mismo criterio que contextoPortal)', () => {
  const ahora = Date.parse('2026-12-25T15:00:00Z');
  const enlace = {
    relacion: 'TITULAR' as const,
    revocadoEn: null,
    borradoEn: null,
    paciente: {
      fechaNacimiento: new Date('1990-05-10T00:00:00Z'),
      borradoEn: null,
      clinica: { portalActivo: true, zonaHoraria: ZONA },
    },
  };

  it('los avisos de cuenta (sin enlace) siempre se ven', () => {
    expect(notificacionVisible(null, ahora)).toBe(true);
  });

  it('enlace vigente de una clínica con portal activo: se ve', () => {
    expect(notificacionVisible(enlace, ahora)).toBe(true);
  });

  it('enlace revocado o suspendido, clínica con portal inactivo o paciente borrado: no se ve', () => {
    expect(
      notificacionVisible({ ...enlace, revocadoEn: new Date() }, ahora),
    ).toBe(false);
    expect(
      notificacionVisible({ ...enlace, borradoEn: new Date() }, ahora),
    ).toBe(false);
    expect(
      notificacionVisible(
        {
          ...enlace,
          paciente: {
            ...enlace.paciente,
            clinica: { portalActivo: false, zonaHoraria: ZONA },
          },
        },
        ahora,
      ),
    ).toBe(false);
    expect(
      notificacionVisible(
        { ...enlace, paciente: { ...enlace.paciente, borradoEn: new Date() } },
        ahora,
      ),
    ).toBe(false);
  });

  it('tutor de un menor que ya cumplió 18 (o sin fecha): no se ve', () => {
    const tutor = { ...enlace, relacion: 'TUTOR' as const };
    expect(notificacionVisible(tutor, ahora)).toBe(false);
    expect(
      notificacionVisible(
        {
          ...tutor,
          paciente: { ...tutor.paciente, fechaNacimiento: null },
        },
        ahora,
      ),
    ).toBe(false);
    expect(
      notificacionVisible(
        {
          ...tutor,
          paciente: {
            ...tutor.paciente,
            fechaNacimiento: new Date('2015-03-01T00:00:00Z'),
          },
        },
        ahora,
      ),
    ).toBe(true);
  });
});
