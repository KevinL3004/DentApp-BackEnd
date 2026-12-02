import { Rol } from '../../generated/prisma/enums';
import { puedeGestionar, puedeCambiarRol } from './politica-usuarios';

const todos = Object.values(Rol);
const permitidos = (actor: Rol) =>
  todos.filter((r) => puedeGestionar(actor, r));

describe('politica-usuarios', () => {
  it('DOCTOR gestiona DOCTOR, ENCARGADA y ASISTENTE', () => {
    expect(permitidos(Rol.DOCTOR).sort()).toEqual(
      [Rol.DOCTOR, Rol.ASISTENTE_ENCARGADA, Rol.ASISTENTE].sort(),
    );
  });

  it('ENCARGADA gestiona solo ASISTENTE', () => {
    expect(permitidos(Rol.ASISTENTE_ENCARGADA)).toEqual([Rol.ASISTENTE]);
  });

  it.each([Rol.ASISTENTE, Rol.PACIENTE, Rol.ADMIN_TECNICO])(
    '%s no gestiona a nadie',
    (rol) => {
      expect(permitidos(rol)).toEqual([]);
    },
  );

  it('nadie gestiona PACIENTE ni ADMIN_TECNICO', () => {
    for (const actor of todos) {
      expect(puedeGestionar(actor, Rol.PACIENTE)).toBe(false);
      expect(puedeGestionar(actor, Rol.ADMIN_TECNICO)).toBe(false);
    }
  });

  it('un cambio de rol exige gestionar el rol anterior y el nuevo', () => {
    expect(
      puedeCambiarRol(Rol.DOCTOR, Rol.ASISTENTE, Rol.ASISTENTE_ENCARGADA),
    ).toBe(true);
    expect(
      puedeCambiarRol(Rol.ASISTENTE_ENCARGADA, Rol.ASISTENTE, Rol.DOCTOR),
    ).toBe(false);
    expect(
      puedeCambiarRol(Rol.ASISTENTE_ENCARGADA, Rol.DOCTOR, Rol.ASISTENTE),
    ).toBe(false);
    expect(puedeCambiarRol(Rol.DOCTOR, Rol.ASISTENTE, Rol.PACIENTE)).toBe(
      false,
    );
  });
});
