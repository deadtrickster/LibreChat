# syntax=docker/dockerfile:1.7
# The games service. Build with this directory as the context:
#   docker build -t gamesd services/games          (from the repo root)
#   docker build -t gamesd .                        (from here)

FROM docker.io/library/rust:1.100.0-bookworm AS build
WORKDIR /build
# Dependencies first, against a stub crate: this step only repeats when
# Cargo.toml or Cargo.lock changes. The caches are build caches, so they
# cost no layer space and a rebuild after a source change links only.
COPY Cargo.toml Cargo.lock ./
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/build/target \
    mkdir -p src \
    && echo 'fn main() {}' > src/main.rs \
    && echo '' > src/lib.rs \
    && cargo build --release --locked
COPY src ./src
# engine.rs embeds the curated bundle, so the build context needs it too.
COPY libs ./libs
# templates.rs and app_view.rs embed these at compile time: a missing
# directory is a build failure, not a runtime one, which is the good kind.
COPY templates ./templates
COPY app ./app
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/build/target \
    touch src/lib.rs src/main.rs \
    && cargo build --release --locked \
    && cp target/release/gamesd /usr/local/bin/gamesd

FROM docker.io/library/debian:bookworm-slim AS runtime
# curl is here for the container healthcheck; the binary needs nothing.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --no-create-home --uid 10001 gamesd \
    && mkdir -p /var/lib/games \
    && chown gamesd:gamesd /var/lib/games
COPY --from=build /usr/local/bin/gamesd /usr/local/bin/gamesd
ENV GAMES_DB=/var/lib/games/games.db \
    GAMES_ADDR=0.0.0.0:9077
# `games` is a Debian system account already (uid 5), so this one is named for the service.
USER gamesd
VOLUME /var/lib/games
EXPOSE 9077
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
    CMD curl -fsS http://127.0.0.1:9077/healthz || exit 1
ENTRYPOINT ["/usr/local/bin/gamesd"]
