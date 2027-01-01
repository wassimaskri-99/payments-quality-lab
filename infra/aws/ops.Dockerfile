# What a deployment needs beside the services: roles and migrations of the database (no repository on the instance, ADR 0010),
# and in /ops/host the files of the instance: compose.yml, deploy.sh, the certificates of RDS.
# Build from the root: docker build -f infra/aws/ops.Dockerfile .
FROM node:22.23.2-alpine3.23 AS tools
WORKDIR /ops
COPY package.json package-lock.json ./
# the versions of the lock file, without the other tools of development
RUN npm ci --ignore-scripts --no-audit --no-fund && node -e " \
  const p = require('./package.json'); \
  p.devDependencies = { 'node-pg-migrate': p.devDependencies['node-pg-migrate'] }; \
  p.dependencies = { pg: p.dependencies.pg }; \
  fs.writeFileSync('package.json', JSON.stringify(p))" && npm prune --ignore-scripts --no-audit --no-fund

FROM node:22.23.2-alpine3.23
WORKDIR /ops
COPY --from=tools /ops/node_modules ./node_modules
COPY services/payments-api/migrations ./migrations/payments-api
COPY services/ledger-worker/migrations ./migrations/ledger-worker
COPY infra/aws/host/init-rds.mjs infra/aws/host/migrate.sh ./
COPY infra/aws/compose.yml infra/aws/host/deploy.sh ./host/
COPY contracts/mangopay-subset.yaml ./host/contracts/
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/eu-north-1/eu-north-1-bundle.pem ./host/rds-ca.pem
ENV NODE_EXTRA_CA_CERTS=/ops/host/rds-ca.pem PGSSLMODE=verify-full
USER node
