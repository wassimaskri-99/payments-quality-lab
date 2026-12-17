FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY contracts ./contracts
COPY services ./services
EXPOSE 3100
ENV WORKER_PORT=3100 WORKER_HOST=0.0.0.0
CMD ["npx", "tsx", "services/ledger-worker/src/main/worker.ts"]
