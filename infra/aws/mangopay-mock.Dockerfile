# The simulator of Mangopay (mocks/mangopay), and the gateway in front of it and of payments-api: two commands, one image.
# Only for the demonstration on AWS. Build from the root: docker build -f infra/aws/mangopay-mock.Dockerfile .
FROM node:22.23.2-alpine3.23 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY infra/aws/tsconfig.json ./infra/aws/
COPY mocks/mangopay ./mocks/mangopay
RUN npx tsc -p infra/aws/tsconfig.json

FROM node:22.23.2-alpine3.23
ENV NODE_ENV=production
WORKDIR /app
COPY infra/aws/gateway.mjs ./
COPY --from=build /app/build/mocks/mangopay ./mangopay
# the volume of the state file takes this owner
RUN mkdir /state && chown node /state
USER node
CMD ["node", "mangopay/server.js"]
