FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY frontendnext/ ./frontendnext/

ARG NEXT_PUBLIC_API_BASE=http://localhost:5000
ENV NEXT_PUBLIC_API_BASE=$NEXT_PUBLIC_API_BASE

RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app/frontendnext

ENV NODE_ENV=production
ENV PORT=3000

COPY --from=builder /app/package.json /app/package.json
COPY --from=builder /app/node_modules /app/node_modules
COPY --from=builder /app/frontendnext/.next ./.next
COPY --from=builder /app/frontendnext/public ./public

EXPOSE 3000

CMD ["node", "/app/node_modules/next/dist/bin/next", "start", "-p", "3000"]
