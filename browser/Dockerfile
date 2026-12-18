ARG NODE_VERSION=24
ARG PLAYWRIGHT_VERSION
FROM node:${NODE_VERSION}-bookworm-slim AS runtime
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble
COPY --from=runtime /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
ENTRYPOINT ["./node_modules/.bin/playwright", "test"]
