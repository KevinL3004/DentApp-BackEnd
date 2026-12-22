/** Años cumplidos a `hoy` (ambas `YYYY-MM-DD`, ya en la zona de la clínica). */
export function calcularEdad(nacimiento: string, hoy: string): number {
  const [ny, nm, nd] = nacimiento.split('-').map(Number);
  const [hy, hm, hd] = hoy.split('-').map(Number);
  let edad = hy - ny;
  if (hm < nm || (hm === nm && hd < nd)) edad--;
  return edad;
}

/** Menor = menos de 18 años en la zona de la clínica (RN-PE-02); sin fecha se trata como adulto (PE-05). */
export const esMenorDeEdad = (
  nacimiento: string | null | undefined,
  hoy: string,
): boolean => (nacimiento ? calcularEdad(nacimiento, hoy) < 18 : false);
