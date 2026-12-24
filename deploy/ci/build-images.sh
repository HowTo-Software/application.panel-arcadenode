#!/usr/bin/env bash
# Builds and publishes every image of a release. Prints "<name>=sha256:<digest> ..." on stdout and progress on stderr.
#   deploy/ci/build-images.sh <commit>
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
COMMIT="${1:?usage: build-images.sh <commit>}"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "Expected a full commit SHA." >&2; exit 1; }
REGISTRY=ghcr.io/howto-software
export BUILDX_NO_DEFAULT_ATTESTATIONS=1
RESULT=()

build() {
  local name=$1; shift
  local ref="$REGISTRY/arcadenode-$name" digest
  echo "::group::$name" >&2
  docker build --pull --platform linux/amd64 --label "org.opencontainers.image.source=https://github.com/HowTo-Software/application.panel-arcadenode" \
    --tag "$ref:$COMMIT" "$@" >&2
  docker push --quiet "$ref:$COMMIT" >&2
  digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref:$COMMIT" | sed -n "s|^$ref@||p" | head -n 1)
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "::error::$name has no digest." >&2; exit 1; }
  echo "::endgroup::" >&2
  RESULT+=("$name=$digest")
}

docker build --pull --platform linux/amd64 --tag arcadenode-api-base:"$COMMIT" backend >&2
# The base only exists locally, so this build must not try to pull it.
api() {
  local ref="$REGISTRY/arcadenode-api" digest
  docker build --platform linux/amd64 --build-arg "BASE=arcadenode-api-base:$COMMIT" --file deploy/ci/api.Dockerfile --tag "$ref:$COMMIT" . >&2
  docker push --quiet "$ref:$COMMIT" >&2
  digest=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref:$COMMIT" | sed -n "s|^$ref@||p" | head -n 1)
  [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "::error::api has no digest." >&2; exit 1; }
  RESULT+=("api=$digest")
}
api
build ui frontend
build files-node backend/ArcadeNode.Node
build quota backend/ArcadeNode.Quota
for game in minecraft minecraft-bedrock project-zomboid arma-reforger; do
  build "$game" "game-servers/$game"
  [[ "$(docker image inspect --format '{{index .Config.Labels "arcadenode.managed"}}' "$REGISTRY/arcadenode-$game:$COMMIT")" == 2 ]] ||
    { echo "::error::$game is not a managed game image." >&2; exit 1; }
done
echo "${RESULT[*]}"
