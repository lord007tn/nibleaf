#!/bin/sh
set -eu

cmd="${1:-help}"
# Platforms that run one image per service without a per-service command (for
# example Coolify Docker Image applications) select the role through
# NIBLEAF_COMMAND instead. An explicit command argument always wins.
if [ "$cmd" = "help" ] && [ -n "${NIBLEAF_COMMAND:-}" ]; then
  cmd="$NIBLEAF_COMMAND"
  if [ "$#" -gt 0 ]; then shift; fi
  set -- "$cmd" "$@"
fi

# Known weak/demo secrets that must never be used in production. The compose
# file ships these as defaults so local `docker compose up` works out of the box;
# in production they are a hard failure.
WEAK_SECRET_COMPOSE="change-me-in-production-32chars-minimum"
WEAK_SECRET_DEV="dev-secret-change-me-please-32chars-min"

# Refuse to start in production with an empty or known-default auth secret.
require_prod_secret() {
  if [ "${NODE_ENV:-}" != "production" ]; then
    return 0
  fi
  secret="${BETTER_AUTH_SECRET:-}"
  if [ -z "$secret" ] || [ "$secret" = "$WEAK_SECRET_COMPOSE" ] || [ "$secret" = "$WEAK_SECRET_DEV" ]; then
    echo "[nibleaf] FATAL: BETTER_AUTH_SECRET is unset or a known weak default while NODE_ENV=production." >&2
    echo "[nibleaf] Generate a strong secret and set it in your environment:" >&2
    echo "[nibleaf]     openssl rand -hex 32" >&2
    echo "[nibleaf] See https://docs.nibleaf.com/self-hosting/production for the production checklist." >&2
    exit 1
  fi
}

# Seed only when explicitly opted in, or in development. Never auto-seed in prod.
should_seed() {
  if [ "${NIBLEAF_RUN_SEED:-}" = "true" ] || [ "${NIBLEAF_RUN_SEED:-}" = "1" ]; then
    return 0
  fi
  if [ "${NODE_ENV:-}" = "development" ]; then
    return 0
  fi
  return 1
}

case "$cmd" in
  migrate)
    require_prod_secret
    echo "[nibleaf] applying database migrations…"
    (cd packages/database && node ../../node_modules/prisma/build/index.js migrate deploy)
    if should_seed; then
      echo "[nibleaf] seeding demo data…"
      # NIBLEAF_RUN_SEED is an explicit operator opt-in, so pass ALLOW_SEED=1 to
      # clear the seed script's own production guard (it otherwise refuses to
      # seed when NODE_ENV=production). Seeding is idempotent and never runs
      # unless opted in.
      (cd apps/server && ALLOW_SEED=1 node --import tsx src/database/seed/index.ts) || echo "[nibleaf] seed skipped (continuing)"
    else
      echo "[nibleaf] skipping seed (set NIBLEAF_RUN_SEED=true to enable)"
    fi
    echo "[nibleaf] migrate complete"
    ;;
  clickhouse-migrate)
    echo "[nibleaf] applying ClickHouse analytics migrations…"
    cd packages/clickhouse
    exec node --import tsx scripts/migrate.ts
    ;;
  search-reindex-all)
    require_prod_secret
    shift
    cd apps/server
    exec node --import tsx src/scripts/reindex-search.ts "$@"
    ;;
  grant-admin)
    require_prod_secret
    shift
    cd apps/server
    exec node --import tsx src/scripts/grant-admin.ts "$@"
    ;;
  search-alias-switch)
    shift
    cd packages/qdrant
    exec node --import tsx scripts/switch-alias.ts "$@"
    ;;
  server)
    require_prod_secret
    # Rolling deploys (operations/runbook-rolling-deploys.md): the new API
    # container applies expand-only migrations BEFORE it can become healthy, so
    # a failed migration leaves the container unhealthy and the platform keeps
    # the previous one serving. Prisma serializes concurrent runs with an
    # advisory lock. Never seeds.
    #
    # Prisma waits at most 10 s for its migration advisory lock, so a second
    # replacement starting during another's migration fails fast; retry a
    # bounded number of times. The lock must never be disabled here.
    if [ "${NIBLEAF_MIGRATE_ON_START:-}" = "true" ]; then
      if [ -n "${PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK:-}" ]; then
        echo "[nibleaf] FATAL: PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK must be unset when NIBLEAF_MIGRATE_ON_START=true." >&2
        exit 1
      fi
      attempts="${NIBLEAF_MIGRATE_ATTEMPTS:-5}"
      delay="${NIBLEAF_MIGRATE_RETRY_DELAY_S:-10}"
      attempt=1
      echo "[nibleaf] applying database migrations before start…"
      until (cd packages/database && node ../../node_modules/prisma/build/index.js migrate deploy); do
        if [ "$attempt" -ge "$attempts" ]; then
          echo "[nibleaf] FATAL: migrations failed after $attempt attempts; not starting (the previous container keeps serving)." >&2
          exit 1
        fi
        echo "[nibleaf] migrate attempt $attempt failed; retrying in ${delay}s" >&2
        attempt=$((attempt + 1))
        sleep "$delay"
      done
      echo "[nibleaf] migrations applied"
    fi
    echo "[nibleaf] starting API server on :${API_PORT:-4311}"
    # Keep the service itself under Docker's init so SIGTERM reaches its handler.
    cd apps/server
    exec node --import tsx src/index.ts
    ;;
  worker)
    require_prod_secret
    echo "[nibleaf] starting worker on :${WORKER_PORT:-4312}"
    cd apps/worker
    exec node --import tsx src/index.ts
    ;;
  app)
    export VITE_APP_URL="${APP_URL:?APP_URL is required for web services}"
    node scripts/configure-web-runtime.mjs apps/app/.output
    echo "[nibleaf] starting dashboard on :${PORT:-4310}"
    exec node scripts/graceful-web-service.mjs apps/app/.output/server/index.mjs
    ;;
  admin)
    export VITE_APP_URL="${APP_URL:?APP_URL is required for web services}"
    node scripts/configure-web-runtime.mjs apps/admin/.output
    echo "[nibleaf] starting admin panel on :${PORT:-4315}"
    exec node scripts/graceful-web-service.mjs apps/admin/.output/server/index.mjs
    ;;
  *)
    exec "$@"
    ;;
esac
