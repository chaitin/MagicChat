FROM rust:1.90-bookworm AS sdk-core
WORKDIR /sdk
RUN rustup target add wasm32-unknown-unknown
COPY client/sdk/Cargo.toml client/sdk/Cargo.lock ./
COPY client/sdk/core ./core
RUN cargo build --locked --target wasm32-unknown-unknown --release

FROM rust:1.90-bookworm AS integrations-core
WORKDIR /integrations/core
RUN rustup target add wasm32-unknown-unknown
COPY client/integrations/core/Cargo.toml client/integrations/core/Cargo.lock ./
COPY client/integrations/core/src ./src
RUN cargo build --locked --target wasm32-unknown-unknown --release

FROM node:24-bookworm-slim AS sdk-build
WORKDIR /sdk
COPY client/sdk/package*.json ./
RUN npm ci
COPY client/sdk/tsconfig.json ./
COPY client/sdk/typescript ./typescript
COPY client/sdk/hosts ./hosts
COPY client/sdk/scripts/copy.mjs ./scripts/
COPY --from=sdk-core /sdk/target/wasm32-unknown-unknown/release/magicchat_core.wasm ./target/wasm32-unknown-unknown/release/
RUN node scripts/copy.mjs && node_modules/.bin/tsc

FROM node:24-bookworm-slim AS integrations-build
WORKDIR /integrations
COPY client/integrations/package*.json ./
RUN npm ci --ignore-scripts
COPY client/integrations/tsconfig.json ./
COPY client/integrations/typescript ./typescript
COPY client/integrations/hosts ./hosts
COPY --from=integrations-core /integrations/core/target/wasm32-unknown-unknown/release/magicchat_integrations_core.wasm ./dist/integrations.wasm
RUN node_modules/.bin/tsc

FROM node:24-bookworm-slim AS client-build

WORKDIR /src/client/web

ARG CLIENT_BUILD_COMMIT=development
ENV VITE_CLIENT_BUILD_COMMIT=${CLIENT_BUILD_COMMIT}

RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

COPY client/web/package.json client/web/pnpm-lock.yaml client/web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY client/sdk/ /src/client/sdk/
COPY client/web/ ./
COPY client/shared/ /src/client/shared/
COPY client/sdk/package.json /src/client/sdk/
COPY client/sdk/typescript /src/client/sdk/typescript
COPY client/sdk/hosts /src/client/sdk/hosts
COPY --from=sdk-build /sdk/dist /src/client/sdk/dist
COPY client/integrations/ /src/client/integrations/
COPY --from=integrations-build /integrations/dist /src/client/integrations/dist
COPY assets/fonts/ /src/assets/fonts/
COPY client/admin/public/assets/avatars/builtin /src/client/admin/public/assets/avatars/builtin
RUN pnpm exec tsc -b && pnpm exec vite build

FROM node:24-bookworm-slim AS admin-build

WORKDIR /src/client/admin

RUN corepack enable && corepack prepare pnpm@10.32.1 --activate

COPY client/admin/package.json client/admin/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY client/admin/ ./
RUN pnpm build

FROM alpine:3.22 AS bootstrap-certificate

RUN apk add --no-cache openssl \
  && mkdir -p /out \
  && openssl req -x509 -nodes -newkey rsa:2048 -sha256 -days 3650 \
    -subj "/CN=bootstrap.invalid" \
    -addext "subjectAltName=DNS:bootstrap.invalid" \
    -keyout /out/tls.key \
    -out /out/tls.crt \
  && chmod 600 /out/tls.key \
  && chmod 644 /out/tls.crt

FROM caddy:2-alpine

COPY deploy/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=bootstrap-certificate /out /etc/caddy/bootstrap
COPY --from=client-build /src/client/web/dist /srv/client
COPY --from=admin-build /src/client/admin/dist /srv/admin

RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

EXPOSE 80 443 1443
