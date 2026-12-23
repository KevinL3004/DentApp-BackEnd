/**
 * Formulario 1 = historia dental estándar (PE-08, 6 bloques). El esquema es una tabla: el validador
 * aplica una lista blanca ESTRICTA (clave no declarada = error) y no copia texto en los mensajes
 * (PE-18: nada de texto clínico en errores).
 */
export const FORMULARIO_ACTUAL = 1;

type Campo =
  | { t: 'texto'; max: number }
  | { t: 'bool' }
  | { t: 'int'; min: number; max: number }
  | { t: 'enum'; valores: readonly string[] }
  | { t: 'obj'; campos: Record<string, Campo> }
  | { t: 'lista'; max: number; item: Record<string, Campo> };

const texto = (max: number): Campo => ({ t: 'texto', max });
const SI_NO_SABE = ['SI', 'NO', 'NO_SABE'] as const;
/** Antecedente: Sí / No / No sabe + detalle opcional. */
const ant: Campo = {
  t: 'obj',
  campos: {
    respuesta: { t: 'enum', valores: SI_NO_SABE },
    detalle: texto(300),
  },
};
const siNoAplica = (extra: Record<string, Campo> = {}): Campo => ({
  t: 'obj',
  campos: {
    estado: { t: 'enum', valores: ['SI', 'NO', 'NO_APLICA'] },
    ...extra,
  },
});
const bloque = (
  claves: string[],
  extra: Record<string, Campo> = {},
): Campo => ({
  t: 'obj',
  campos: { ...Object.fromEntries(claves.map((c) => [c, ant])), ...extra },
});

export const ESQUEMA_V1: Record<string, Campo> = {
  motivo: {
    t: 'obj',
    campos: {
      motivoConsulta: texto(500),
      medicoCabecera: {
        t: 'obj',
        campos: { nombre: texto(120), telefono: texto(20) },
      },
    },
  },
  antecedentesMedicos: bloque(
    [
      'hipertension',
      'diabetes',
      'enfermedadCorazon',
      'marcapasosValvula',
      'coagulacion',
      'respiratoria',
      'epilepsia',
      'higado',
      'rinon',
      'tiroides',
      'inmunosupresion',
      'cancer',
      'osteoporosis',
      'psiquiatricoNeurologico',
      'otra',
    ],
    {
      cancerCabezaCuello: { t: 'bool' },
      cirugiasPrevias: texto(500),
      embarazo: siNoAplica({ semanas: { t: 'int', min: 1, max: 45 } }),
      lactancia: siNoAplica(),
    },
  ),
  alergias: bloque([
    'penicilina',
    'analgesicos',
    'anestesiaLocal',
    'latex',
    'otras',
  ]),
  medicamentos: {
    t: 'obj',
    campos: {
      lista: {
        t: 'lista',
        max: 30,
        item: { nombre: texto(80), dosis: texto(40), frecuencia: texto(40) },
      },
      anticoagulantes: { t: 'bool' },
      bifosfonatos: { t: 'bool' },
      corticoides: { t: 'bool' },
      insulina: { t: 'bool' },
    },
  },
  odontologicos: bloque(
    [
      'problemasAnestesia',
      'complicacionesExtraccion',
      'sangradoEncias',
      'sensibilidad',
      'atm',
      'ortodonciaPrevia',
      'protesis',
    ],
    { ultimaVisita: texto(40) },
  ),
  habitos: {
    t: 'obj',
    campos: {
      tabaco: {
        t: 'obj',
        campos: {
          estado: { t: 'enum', valores: ['NO', 'SI', 'EXFUMADOR'] },
          cantidadDia: { t: 'int', min: 0, max: 200 },
        },
      },
      alcohol: texto(80),
      bruxismo: ant,
      morderUnasObjetos: ant,
      respiracionBucal: ant,
      succionDedoChupon: ant,
      cepilladosDia: { t: 'int', min: 0, max: 10 },
      hiloDental: { t: 'enum', valores: ['SI', 'NO'] },
      azucaresFrecuentes: { t: 'enum', valores: ['SI', 'NO'] },
    },
  },
};

export interface ErrorForm {
  ruta: string;
  motivo: 'DESCONOCIDO' | 'TIPO' | 'RANGO';
}

function validarCampo(
  c: Campo,
  v: unknown,
  ruta: string,
  errores: ErrorForm[],
): void {
  const mal = (motivo: ErrorForm['motivo']): void => {
    errores.push({ ruta, motivo });
  };
  switch (c.t) {
    case 'texto':
      if (typeof v !== 'string') return mal('TIPO');
      if (v.length > c.max) mal('RANGO');
      return;
    case 'bool':
      if (typeof v !== 'boolean') mal('TIPO');
      return;
    case 'int':
      if (typeof v !== 'number' || !Number.isInteger(v)) return mal('TIPO');
      if (v < c.min || v > c.max) mal('RANGO');
      return;
    case 'enum':
      if (typeof v !== 'string' || !c.valores.includes(v)) mal('TIPO');
      return;
    case 'obj':
      return validarObjeto(c.campos, v, ruta, errores);
    case 'lista':
      if (!Array.isArray(v)) return mal('TIPO');
      if (v.length > c.max) return mal('RANGO');
      v.forEach((it, i) => validarObjeto(c.item, it, `${ruta}[${i}]`, errores));
      return;
  }
}

function validarObjeto(
  campos: Record<string, Campo>,
  v: unknown,
  ruta: string,
  errores: ErrorForm[],
): void {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    errores.push({ ruta, motivo: 'TIPO' });
    return;
  }
  for (const [k, valor] of Object.entries(v)) {
    const sub = ruta ? `${ruta}.${k}` : k;
    // Object.hasOwn: «__proto__» o «constructor» no cuentan como claves declaradas.
    if (!Object.hasOwn(campos, k)) {
      errores.push({ ruta: sub, motivo: 'DESCONOCIDO' });
    } else if (valor !== undefined) {
      validarCampo(campos[k], valor, sub, errores);
    }
  }
}

/** Devuelve la lista de errores (vacía = válido). Solo rutas y motivos, nunca valores. */
export function validarHistoriaV1(datos: unknown): ErrorForm[] {
  const errores: ErrorForm[] = [];
  validarObjeto(ESQUEMA_V1, datos, '', errores);
  return errores;
}

// ----------------------------------------------------------------------------- alertas

export type OrigenAlerta = 'AUTO' | 'MANUAL';
export interface Alerta {
  clave: string;
  origen: OrigenAlerta;
  visiblePaciente: boolean;
}

type Datos = Record<string, Record<string, unknown> | undefined>;

const esSi = (v: unknown): boolean =>
  typeof v === 'object' &&
  v !== null &&
  (v as { respuesta?: unknown }).respuesta === 'SI';

/** Reglas de PE-08c: función pura. Las AUTO son del propio paciente, por eso `visiblePaciente = true`. */
export function calcularAlertasAuto(datos: unknown): Alerta[] {
  const d = (datos ?? {}) as Datos;
  const m = d.antecedentesMedicos ?? {};
  const a = d.alergias ?? {};
  const med = d.medicamentos ?? {};
  const claves: string[] = [];
  if (esSi(a.penicilina)) claves.push('ALERGIA_ANTIBIOTICOS');
  if (esSi(a.analgesicos)) claves.push('ALERGIA_ANALGESICOS');
  if (esSi(a.anestesiaLocal)) claves.push('ALERGIA_ANESTESIA');
  if (esSi(a.latex)) claves.push('ALERGIA_LATEX');
  if (esSi(a.otras)) claves.push('ALERGIA_OTRA');
  if (esSi(m.coagulacion)) claves.push('COAGULACION');
  if (med.anticoagulantes === true) claves.push('ANTICOAGULANTES');
  if (med.bifosfonatos === true) claves.push('BIFOSFONATOS');
  if (esSi(m.enfermedadCorazon)) claves.push('ENFERMEDAD_CORAZON');
  if (esSi(m.marcapasosValvula)) claves.push('MARCAPASOS_VALVULA');
  if (esSi(m.diabetes)) claves.push('DIABETES');
  const emb = m.embarazo as { estado?: unknown } | undefined;
  if (emb?.estado === 'SI') claves.push('EMBARAZO');
  if (esSi(m.epilepsia)) claves.push('EPILEPSIA');
  return claves.map((clave) => ({
    clave,
    origen: 'AUTO',
    visiblePaciente: true,
  }));
}

/** Claves permitidas para alertas manuales: cualquier antecedente del esquema (lista cerrada, sin texto libre). */
export const CLAVES_MANUALES: ReadonlySet<string> = new Set(
  Object.entries(ESQUEMA_V1).flatMap(([bloqueClave, c]) =>
    c.t === 'obj'
      ? Object.entries(c.campos)
          .filter(([, sub]) => sub === ant)
          .map(([k]) => `${bloqueClave}.${k}`)
      : [],
  ),
);

export interface CambioAlertasManuales {
  agregar?: Array<{ clave: string; visiblePaciente?: boolean }>;
  quitar?: string[];
}

/**
 * Fusiona: AUTO recalculadas + MANUAL previas, aplicando `agregar`/`quitar`. Una clave AUTO nunca se duplica
 * como manual. `visiblePaciente` de una manual es false salvo marca expresa del DOCTOR (§2.7 M6).
 */
export function materializarAlertas(
  datos: unknown,
  previas: unknown,
  cambio: CambioAlertasManuales = {},
): Alerta[] {
  const auto = calcularAlertasAuto(datos);
  const claveAuto = new Set(auto.map((x) => x.clave));
  const manuales = new Map<string, Alerta>();
  if (Array.isArray(previas)) {
    for (const p of previas as Alerta[]) {
      if (p?.origen === 'MANUAL' && CLAVES_MANUALES.has(p.clave)) {
        manuales.set(p.clave, p);
      }
    }
  }
  for (const q of cambio.quitar ?? []) manuales.delete(q);
  for (const x of cambio.agregar ?? []) {
    manuales.set(x.clave, {
      clave: x.clave,
      origen: 'MANUAL',
      visiblePaciente: x.visiblePaciente === true,
    });
  }
  return [
    ...auto,
    ...[...manuales.values()].filter((m) => !claveAuto.has(m.clave)),
  ];
}
