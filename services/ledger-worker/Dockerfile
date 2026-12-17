# Build stage: compile TypeScript to JavaScript (dev dependencies stay in this stage).
FROM node:22.23.2-alpine3.23 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY services ./services
RUN npx tsc -p tsconfig.build.json

# Runtime stage: production dependencies only, compiled code, non-root user, health check.
FROM node:22.23.2-alpine3.23
LABEL org.opencontainers.image.source="https://github.com/wassimaskri-99/payments-quality-lab"
ENV NODE_ENV=production WORKER_HOST=0.0.0.0 WORKER_PORT=3100
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# same layout as the repository: the code finds contracts/ relative to its own folder
COPY contracts ./contracts
COPY --from=build /app/build/services/ledger-worker ./services/ledger-worker
USER node
EXPOSE 3100
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:${WORKER_PORT}/health || exit 1
# node itself is PID 1 (no npm/tsx wrapper): it receives SIGTERM and closes cleanly
CMD ["node", "services/ledger-worker/src/main/worker.js"]
