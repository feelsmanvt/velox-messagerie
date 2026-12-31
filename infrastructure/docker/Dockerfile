# Zouplin — image de production : client Web + serveur Rust dans une image minimale.
# Construction depuis la racine du dépôt :  docker build -f infrastructure/docker/Dockerfile -t velox .

# ---------- 1. Client Web ----------
FROM node:22-alpine AS web
WORKDIR /web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY apps/web/ ./
RUN npm run build

# ---------- 2. Serveur Rust ----------
FROM rust:1-bookworm AS server
WORKDIR /src
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/core ./core
COPY server/migrations ./migrations
# Images incluses dans le programme (badge Testeur)
COPY server/assets ./assets
RUN cargo build --release --locked

# ---------- 3. Exécution ----------
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tzdata && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home /app velox
WORKDIR /app
COPY --from=server /src/target/release/velox-server /app/velox-server
COPY --from=web /web/dist /app/web
ENV BIND_ADDR=0.0.0.0:8080 \
    WEB_DIST=/app/web \
    MEDIA_DIR=/app/data/media \
    TRUST_PROXY=true \
    RUST_LOG=velox_server=info,tower_http=warn
RUN mkdir -p /app/data/media && chown -R velox:velox /app/data
USER velox
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["/bin/bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8080 && printf 'GET /api/health HTTP/1.0\\r\\n\\r\\n' >&3 && grep -q '200' <&3"]
ENTRYPOINT ["/app/velox-server"]
