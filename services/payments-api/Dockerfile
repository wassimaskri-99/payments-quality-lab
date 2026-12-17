FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY contracts ./contracts
COPY services ./services
EXPOSE 3000
CMD ["npx", "tsx", "services/payments-api/src/main/server.ts"]
