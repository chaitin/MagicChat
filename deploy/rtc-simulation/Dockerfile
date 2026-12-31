ARG GO_IMAGE=golang:1.27-alpine
FROM ${GO_IMAGE}
RUN apk add --no-cache build-base iproute2 ca-certificates
WORKDIR /workspace/server/internal/httpserver
