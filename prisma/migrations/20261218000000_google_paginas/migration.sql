-- Aditiva: contador de páginas leídas del calendario en curso (tope contra una paginación sin fin).
ALTER TABLE "google_importaciones" ADD COLUMN "paginas" INTEGER NOT NULL DEFAULT 0;
