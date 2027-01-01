# Multi-stage build: compiles a single Rust binary (with embedded frontend & SQLite)
# and copies it into a minimal non-root Debian-slim runtime image.

FROM rust:1-bookworm AS builder
WORKDIR /app
ARG CARGO_BUILD_JOBS=2
ENV CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS}

# Cache dependency compilation separately from application source.
COPY Cargo.toml Cargo.lock* ./
RUN mkdir -p src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release --locked \
    && rm -rf src

COPY migrations ./migrations
COPY web ./web
COPY src ./src
COPY deploy/koreader ./deploy/koreader
# Farben der Cover und die Seite geteilter Regale kommen aus dem Kit.
COPY kit/rust/src ./kit/rust/src
# Touch main.rs so cargo rebuilds the actual binary instead of the stub.
RUN touch src/main.rs && cargo build --release --locked

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 1000 --create-home --shell /usr/sbin/nologin library \
    && mkdir -p /data \
    && chown -R library:library /data

COPY --from=builder /app/target/release/library /usr/local/bin/library

USER library
WORKDIR /data
VOLUME ["/data"]
EXPOSE 8080

ENV BIND_ADDR=0.0.0.0:8080 \
    DATA_DIR=/data \
    AUTH_MODE=authelia \
    RUST_LOG=library=info,tower_http=info

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/health >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/library"]
