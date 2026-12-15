# syntax=docker/dockerfile:1
FROM rust:1-bookworm AS build
ARG WASM_BINDGEN_VERSION=0.2.130
ARG PNPM_VERSION=11.0.8
RUN rustup target add wasm32-unknown-unknown \
    && cargo install wasm-bindgen-cli --version ${WASM_BINDGEN_VERSION} --locked
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@${PNPM_VERSION}
WORKDIR /src
COPY . .
RUN pnpm install --frozen-lockfile \
    && pnpm --dir web wasm \
    && pnpm --dir web build
RUN cargo build --release -p schematic-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --no-create-home schematic
COPY --from=build /src/target/release/schematic-server /usr/local/bin/schematic-server
COPY --from=build /src/web/dist /app/web/dist
ENV BIND=0.0.0.0:8080 STATIC_DIR=/app/web/dist
USER schematic
EXPOSE 8080
CMD ["schematic-server"]
