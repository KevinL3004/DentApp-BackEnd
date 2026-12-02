import 'dotenv/config';
import { execSync } from 'node:child_process';

/**
 * Prepara la base de pruebas: misma instancia que la de desarrollo pero otra base
 * (`<nombre>_test`, creada una vez con `CREATE DATABASE`). Solo aplica migraciones
 * (`migrate deploy`, no destructivo); las pruebas usan correos con sufijo aleatorio,
 * por lo que no necesitan una base limpia. Nunca apunta a una base que no termine en `_test`.
 */
export default function globalSetup() {
  const origen = process.env.DATABASE_URL;
  if (!origen) throw new Error('Falta DATABASE_URL en .env');
  const url = new URL(origen);
  const base = url.pathname.replace(/^\//, '').replace(/_test$/, '');
  url.pathname = `/${base}_test`;
  if (!url.pathname.endsWith('_test'))
    throw new Error('Base de pruebas inválida');
  process.env.DATABASE_URL = url.toString();
  execSync('npx prisma migrate deploy', {
    stdio: 'pipe',
    env: process.env,
  });
}
