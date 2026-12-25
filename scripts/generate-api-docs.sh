#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$ROOT_DIR/server"

go run github.com/swaggo/swag/cmd/swag@v1.16.6 init \
  --generalInfo main.go \
  --dir cmd/server,internal/httpserver,internal/api/http/client,internal/api/http/admin,internal/application/sticker \
  --output ../api-docs \
  --outputTypes go,json,yaml \
  --parseInternal
