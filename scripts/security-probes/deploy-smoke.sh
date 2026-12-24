#!/usr/bin/env bash
# Exercises deploy/ci/arcadenode-deploy with stand-ins for docker, sudo, curl and openssl. Touches nothing outside a temporary folder.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
ROOT=$(mktemp -d)
trap 'rm -rf -- "$ROOT"' EXIT
mkdir -p "$ROOT/bin" "$ROOT/files" "$ROOT/state"
cp deploy/ci/{arcadenode-deploy,arcadenode-quota-update,compose.node.yml,compose.panel.yml} docker-compose.yml "$ROOT/files/"
printf 'FILES_BIND_IP=192.0.2.10\nPANEL_HOST=panel.example.test\nPANEL_BIND_IP=192.0.2.20\n' > "$ROOT/deploy.env"

# Every stand-in writes its arguments to calls. "broken" holds the digest of a release that never becomes healthy.
cat > "$ROOT/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$ROOT/calls"
[[ $1 != login ]] || { cat > "$ROOT/token"; exit 0; }
if [[ $1 == compose ]]; then
  [[ " $* " != *" migrate "* || ! -e "$ROOT/migration-fails" ]] || exit 1
  if [[ " $* " == *" up "* ]]; then
    release=$(printf '%s\n' "$@" | grep '\.env$' | tail -n 1)
    if [[ -s "$ROOT/broken" ]] && grep -qf "$ROOT/broken" "$release"; then touch "$ROOT/down"; else rm -f "$ROOT/down"; fi
  fi
fi
[[ "$1 $2" != "container inspect" ]] || { [[ -e "$ROOT/down" ]] && echo "true 4" || echo "true 0"; }
EOF
cat > "$ROOT/bin/sudo" <<'EOF'
#!/usr/bin/env bash
echo "sudo $*" >> "$ROOT/calls"
EOF
cat > "$ROOT/bin/openssl" <<'EOF'
#!/usr/bin/env bash
[[ -e "$ROOT/down" ]] || echo "-----BEGIN CERTIFICATE-----"
EOF
cat > "$ROOT/bin/curl" <<'EOF'
#!/usr/bin/env bash
[[ -e "$ROOT/down" ]] && printf 502 || printf 401
EOF
printf '#!/bin/sh\nexit 0\n' > "$ROOT/bin/logger"
chmod +x "$ROOT"/bin/*
export ROOT

hash() { printf '%064d' "$1"; }
commit() { printf '%040d' "$1"; }
images() { local role=$1 n=$2 name; for name in $([[ $role == node ]] && echo files-node quota || echo api ui) minecraft minecraft-bedrock project-zomboid arma-reforger; do printf ' %s=sha256:%s' "$name" "$(hash "$n")"; done; }
bundle() { (cd "$ROOT/files" && if [[ $1 == node ]]; then cat arcadenode-deploy arcadenode-quota-update compose.node.yml; else cat arcadenode-deploy docker-compose.yml compose.panel.yml; fi) | sha256sum | cut -d' ' -f1; }
request() {
  local role=$1; shift
  : > "$ROOT/calls"
  echo registry-token | ARCADENODE_TEST_PATH="$ROOT/bin:" ARCADENODE_DEPLOY_FILES="$ROOT/files" ARCADENODE_DEPLOY_STATE="$ROOT/state" \
    ARCADENODE_DEPLOY_CONFIG="$ROOT/deploy.env" ARCADENODE_DEPLOY_TRIES=4 ARCADENODE_DEPLOY_PAUSE=0 SSH_ORIGINAL_COMMAND="$*" \
    bash "$ROOT/files/arcadenode-deploy" "$role" > "$ROOT/out" 2>&1
}
fail() { echo "FAILED: $*"; cat "$ROOT/out" "$ROOT/calls"; exit 1; }
running() { grep -q "ARCADENODE_COMMIT=$(commit "$1")" "$ROOT/state/current.env"; }
called() { grep -qF -- "$1" "$ROOT/calls"; }

for role in node panel; do
  rm -rf "$ROOT/state"; mkdir "$ROOT/state"; rm -f "$ROOT/broken" "$ROOT/down"
  B=$(bundle $role)

  for bad in "" "sh" "deploy" "deploy $(commit 1) $B" "deploy $(commit 1) $B$(images $role 1) x=\$(id)" "deploy main $B$(images $role 1)" "deploy $(commit 1) $(hash 9)$(images $role 1)" "rollback"; do
    if request $role "$bad"; then fail "$role accepted: $bad"; fi
    if called docker; then fail "$role called Docker for: $bad"; fi
  done
  echo "ok   $role refuses malformed requests, changed deploy files and a rollback without a release"

  request $role "deploy $(commit 1) $B$(images $role 1)" || fail "$role first deploy"
  running 1 || fail "$role release 1"
  [[ "$(cat "$ROOT/token")" == registry-token ]] || fail "$role token"
  if called registry-token; then fail "$role put the token in a command line"; fi
  if [[ $role == node ]]; then
    called "sudo -n $ROOT/files/arcadenode-quota-update sha256:$(hash 1)" || fail "quota driver"
    called "pull --quiet ghcr.io/howto-software/arcadenode-minecraft@sha256:$(hash 1)" || fail "game image"
    if grep -E 'docker (stop|rm|kill|restart)|compose .*(down|--remove-orphans)' "$ROOT/calls"; then fail "a node deploy can stop games"; fi
  else
    [[ $(grep -n ' migrate' "$ROOT/calls" | head -n 1 | cut -d: -f1) -lt $(grep -n ' up -d' "$ROOT/calls" | head -n 1 | cut -d: -f1) ]] || fail "migration order"
  fi
  echo "ok   $role deploys a release"

  request $role "deploy $(commit 2) $B$(images $role 2)" || fail "$role second deploy"
  hash 3 > "$ROOT/broken"
  if request $role "deploy $(commit 3) $B$(images $role 3)"; then fail "$role reported a broken release as good"; fi
  running 2 || fail "$role state after a failure"
  grep -q 'previous one is running again' "$ROOT/out" || fail "$role did not return to the previous release"
  [[ ! -e "$ROOT/down" ]] || fail "$role stayed down"
  echo "ok   $role returns to the previous release when a new one is not healthy"

  request $role rollback || fail "$role rollback"
  running 1 || fail "$role rollback target"
  request $role "deploy $(commit 4) $B$(images $role 4)" || fail "$role deploy after rollback"
  running 4 || fail "$role release 4"
  echo "ok   $role rolls back and moves forward again"
done
touch "$ROOT/migration-fails"
if request panel "deploy $(commit 5) $(bundle panel)$(images panel 5)"; then fail "a failed migration was ignored"; fi
if called ' up -d'; then fail "the panel changed after a failed migration"; fi
running 4 || fail "state after a failed migration"
echo "ok   panel keeps running when a migration fails"
