import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // generate no necesita conexión; migrate sí (falla claro si falta en .env)
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
