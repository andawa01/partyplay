
# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS base
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl \
  && rm -rf /var/lib/apt/lists/*

# Install dependencies for both workspaces.
FROM base AS deps
COPY package.json package-lock.json ./
COPY server/package.json ./server/package.json
COPY client/package.json ./client/package.json
RUN npm ci

# Build the React frontend and Express backend.
FROM deps AS build
COPY server ./server
COPY client ./client

RUN npx prisma generate --schema server/prisma/schema.prisma
RUN npm run build

# Keep Prisma CLI and source available for database migrations.
FROM build AS migrate
ENV NODE_ENV=production
CMD ["npx", "prisma", "migrate", "deploy", "--schema", "server/prisma/schema.prisma"]

# Install production dependencies only.
FROM build AS production-deps
RUN npm prune --omit=dev

# Combined production application: React + Express.
FROM base AS production
ENV NODE_ENV=production

COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=production-deps /app/package.json ./package.json
COPY --from=production-deps /app/server/package.json ./server/package.json

COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/prisma ./server/prisma
COPY --from=build /app/client/dist ./client/dist

USER node

EXPOSE 4000

CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy --schema server/prisma/schema.prisma && exec node server/dist/index.js"]
