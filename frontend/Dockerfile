# syntax=docker/dockerfile:1
# The Next.js site. Build from the repository root:
#   docker build -f frontend/Dockerfile -t bytelog-web .
# API_INTERNAL_URL is where the server reaches the API; Next.js resolves its /api rewrite at build
# time, so it is a build argument (the runtime environment repeats it for server-side fetches).

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-bookworm-slim AS build
WORKDIR /app
ARG API_INTERNAL_URL=http://api:8080
ARG SITE_URL=http://localhost:3000
ENV API_INTERNAL_URL=$API_INTERNAL_URL \
    SITE_URL=$SITE_URL \
    BYTELOG_STANDALONE=1 \
    NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY frontend/ ./
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ARG API_INTERNAL_URL=http://api:8080
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    API_INTERNAL_URL=$API_INTERNAL_URL
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
