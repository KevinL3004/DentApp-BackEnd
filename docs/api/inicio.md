# API — Pantalla de inicio del personal

Decisión de Kevin (2026-12-30): la página de inicio del personal (web y móvil) muestra una bienvenida y un
resumen con lo más relevante. Sustituye, solo para la pantalla de inicio, la línea del requisito 1 «El
resumen o las alertas del día van en la campana de notificaciones»: la campana (`GET /avisos`) no cambia.

## `GET /api/v1/inicio/resumen`

- **Roles**: `DOCTOR`, `ASISTENTE_ENCARGADA`, `ASISTENTE`. Cuenta de paciente → 403 `ACCESO_DENEGADO`;
  `ADMIN_TECNICO` → 403; sin token → 401.
- **Alcance**: siempre la clínica de la sesión. Fechas y días en la zona de la clínica (`clinicas.zonaHoraria`).
- **Límites**: 30/min por usuario (429 `DEMASIADOS_INTENTOS`) y 120/min por IP. `Cache-Control: no-store`.
- **Datos mínimos**: de los pacientes solo el nombre en `proximasCitas`; sin teléfono, DPI ni datos clínicos.
- Una sola transacción REPEATABLE READ: todos los números son de la misma foto.

```jsonc
{
  "generadoEn": "2026-12-30T16:00:00.000Z",
  "usuario": { "nombre": "Dra. Ana López", "rol": "DOCTOR" },
  "clinica": { "nombre": "Clínica Sonrisas" },
  "hoy": {
    "fecha": "2026-12-30",          // fecha local de la clínica
    "citasTotal": 13,               // todas las del día (cualquier estado, sin borradas)
    "citasPendientes": 10,          // SOLICITADA + AGENDADA + CONFIRMADA
    "citasAtendidas": 1,
    "citasNoAsistio": 1,
    "citasCanceladas": 1,
    "proximasCitas": [              // máx. 5; activas (SOLICITADA/AGENDADA/CONFIRMADA) con fin > ahora y que
      {                             // empiezan hoy; incluye la que está en curso. Orden: inicio, id.
        "id": "uuid",
        "inicio": "2026-12-30T15:45:00.000Z",
        "hora": "09:45",            // HH:mm local
        "pacienteNombre": "Lucía Gómez",
        "motivo": "Limpieza",       // o null (texto no clínico de la cita)
        "estado": "CONFIRMADA",
        "sillon": "Sillón 1",       // o null
        "doctorNombre": "Dra. Ana López"
      }
    ]
  },
  "pendientes": {
    "comprobantesPorRevisar": 1,    // comprobantes del portal PENDIENTE
    "solicitudesAccesoPortal": 2,   // solicitudes de acceso al portal PENDIENTE
    "citasPorAceptar": 2            // citas SOLICITADA (todas, también las pasadas sin resolver)
  },
  "finanzas": {                     // SOLO DOCTOR y ASISTENTE_ENCARGADA; para ASISTENTE la clave no existe
    "cobradoHoy": "100.00",         // Σ pagos vigentes (no anulados) con pagadoEn hoy (local), abonos incluidos
    "cobradoMes": "400.00",         // ídem, mes calendario local
    "saldoPendienteTotal": "230.00",// Σ de los saldos deudores por paciente (fórmula de pagos/saldo.ts);
                                    // un saldo a favor no compensa la deuda de otro paciente
    "moneda": "GTQ"
  },
  "pacientes": {
    "nuevosMes": 2,                 // pacientes registrados este mes (local), sin borrados
    "totalActivos": 6               // pacientes sin borrar
  },
  "semana": [                       // 7 días desde hoy; citas no canceladas por día local
    { "fecha": "2026-12-30", "citas": 12 },
    { "fecha": "2026-12-31", "citas": 1 }
    // … 7 elementos
  ]
}
```

**Finanzas por rol**: los totales de la clínica son «Reportes BI» en la matriz de Auth (C): DOCTOR y
ENCARGADA sí, ASISTENTE sin acceso. El estado de cuenta de cada paciente sigue siendo de todo el personal.
Laboratorio aún no existe en el esquema: cuando exista se añadirá su contador a `pendientes`.
