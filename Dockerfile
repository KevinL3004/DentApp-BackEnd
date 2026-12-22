# DentApp API — imagen de producción (Render). Multi-etapa, Node 22, usuario no root.
# Uso local: docker build -t dentapp-api .
# Imagen base fijada por versión Y digest (reproducible). Para subirla: docker buildx imagetools inspect node:<versión>-bookworm-slim
ARG NODE_IMAGE=node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

# ---- Etapa 1: dependencias + cliente de Prisma + compilación ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
# El postinstall (prisma generate) necesita el esquema y la configuración
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npx prisma generate && npm run build \
  && npm prune --omit=dev

# ---- Etapa 2: runtime ----
# node_modules ya sin devDependencies (npm prune). `prisma` es dependencia de producción: la imagen
# lleva la CLI para `migrate deploy` (probado en el CI; las migraciones reales corren en el workflow
# migrar-y-desplegar, no en Render). Ver docs/despliegue.md.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
# openssl: lo necesita el motor de esquema de Prisma (migrate deploy) en Debian slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json /app/prisma.config.ts ./
COPY --from=build --chown=node:node /app/prisma ./prisma
USER node
EXPOSE 3001
# Render inyecta PORT; el valor por defecto de la app es 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main"]
