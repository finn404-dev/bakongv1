FROM node:20-alpine AS base

# Install dependencies
RUN apk add --no-cache openssl

WORKDIR /app

# Enable corepack for pnpm/yarn
RUN corepack enable

FROM base AS deps

COPY package.json package-lock.json* ./
COPY apps/api/package.json ./apps/api/
COPY apps/worker/package.json ./apps/worker/
COPY apps/admin/package.json ./apps/admin/
COPY packages/database/package.json ./packages/database/
COPY packages/bakong-client/package.json ./packages/bakong-client/
COPY packages/queue/package.json ./packages/queue/
COPY packages/config/package.json ./packages/config/

RUN npm install --legacy-peer-deps

FROM base AS builder

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Generate Prisma Client
RUN cd packages/database && npx prisma generate

# Build all packages and apps
RUN npm run build || true

FROM base AS api

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/api ./apps/api
COPY --from=builder /app/prisma ./prisma

WORKDIR /app/apps/api

EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/index.js"]

FROM base AS worker

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/worker ./apps/worker
COPY --from=builder /app/prisma ./prisma

WORKDIR /app/apps/worker

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/index.js"]

FROM base AS admin

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/admin ./apps/admin

WORKDIR /app/apps/admin

EXPOSE 3001

CMD ["npm", "start"]
