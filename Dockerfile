FROM node:24-bookworm-slim AS builder
WORKDIR /srv/guard
ENV NEXT_TELEMETRY_DISABLED=1
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run check && npm test && npm run build && npm prune --omit=dev --no-audit
FROM node:24-bookworm-slim
WORKDIR /srv/guard
ENV NODE_ENV=production GUARD_ENTERPRISE=1 BIND=0.0.0.0 PORT=4317
COPY --from=builder /srv/guard/node_modules ./node_modules
COPY --from=builder /srv/guard/out ./out
COPY --from=builder /srv/guard/server ./server
COPY --from=builder /srv/guard/runtime ./runtime
COPY --from=builder /srv/guard/scripts/client.ts ./scripts/client.ts
COPY --from=builder /srv/guard/sdk ./sdk
COPY package.json tsconfig.json ./
USER node
EXPOSE 4317
CMD ["node","--import","tsx","server/boot.ts"]
