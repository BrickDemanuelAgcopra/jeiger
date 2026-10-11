#!/usr/bin/env bash
# Build every image in `images.json` at one tag and load it into the local k3s.
#
#   infra/release/local/build-fleet.sh v0.1.0
#   infra/release/local/build-fleet.sh v0.1.0 web-consumer api-worker   # a subset
#
# P41b · TASK-041b. The rehearsal's answer to the `images` job in `deploy.yml`:
# same Dockerfiles, same targets, same `NEXT_PUBLIC_*` build arguments, same
# image references — and then `docker save | ctr import` instead of a registry
# push, because this cluster pulls nothing (`global.imagePullPolicy: Never`).
#
# It is deliberately NOT a second build matrix. `images.json` is the list,
# `web-build-args.sh` is the `NEXT_PUBLIC_*` derivation and `image-refs.sh` is
# the derivation of the TAG; duplicating any of them here is how the rehearsal
# ends up building something the pipeline would not.
#
# ## The tag is the one that bit
#
# `jeiger.image` appends `-<env>` for a `kind: web` deployable (P39, PRD §12
# question 196), so a staging release pulls `web-consumer:v0.1.0-staging` while
# a naive `-t jeiger/web-consumer:v0.1.0` builds something else entirely. With
# `imagePullPolicy: Never` the symptom is `ErrImageNeverPull` on three pods and
# a tag nobody wrote down — precisely the failure `image-refs.sh`'s own header
# says it exists to prevent, and it happened here anyway, because the first
# version of this script was not asking it.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
readonly SCRIPT_DIR REPO_ROOT
readonly K3S_CONTAINER="${JEIGER_K3S_CONTAINER:-jeiger-k3s}"

TAG="${1-}"
[[ -n $TAG ]] || {
  printf 'usage: build-fleet.sh <tag> [image…]\n' >&2
  exit 2
}
shift || true
WANTED=("$@")

cd "$REPO_ROOT"

# What the chart says a `staging` release at this tag pulls. One line per image,
# `name<TAB>ghcr.io/owner/name:tag`.
mapfile -t REFS < <("${SCRIPT_DIR}/../image-refs.sh" staging "$TAG")
((${#REFS[@]})) || {
  printf 'image-refs.sh printed nothing for %s\n' "$TAG" >&2
  exit 1
}

# `local_ref_for <name>` — the chart's reference with the registry stripped.
# Nothing is pushed here and the overlay sets `global.registry: jeiger`, so the
# local tag is the chart's own minus the host.
local_ref_for() {
  printf '%s\n' "${REFS[@]}" |
    awk -v want="$1" -F'\t' '$1 == want { sub(".*/", "", $2); print "jeiger/" $2 }'
}

mapfile -t ALL < <(node -e '
  const images = require("./infra/docker/images.json");
  for (const i of images) if (i.buildable) console.log([i.name, i.dockerfile, i.target].join("\t"));
')

for entry in "${ALL[@]}"; do
  IFS=$'\t' read -r name dockerfile target <<<"$entry"

  if ((${#WANTED[@]})) && ! printf '%s\n' "${WANTED[@]}" | grep -qx "$name"; then
    continue
  fi

  args=()

  # The build arguments `images.json` states (APP, PORT), then — for a
  # `perEnvironment` image — the four the CHART derives. Reading those from
  # `web-build-args.sh` rather than from the values file is what makes the
  # browser bundle and the ConfigMap beside it agree.
  while IFS='=' read -r key value; do
    [[ -n $key ]] && args+=(--build-arg "${key}=${value}")
  done < <(node -e '
    const images = require("./infra/docker/images.json");
    const image = images.find((i) => i.name === process.argv[1]);
    for (const [k, v] of Object.entries(image.buildArgs ?? {})) console.log(`${k}=${v}`);
  ' "$name")

  if node -e '
    const images = require("./infra/docker/images.json");
    process.exit(images.find((i) => i.name === process.argv[1]).perEnvironment ? 0 : 1);
  ' "$name"; then
    while IFS= read -r line; do
      [[ -n $line ]] && args+=(--build-arg "$line")
    done < <("${SCRIPT_DIR}/../web-build-args.sh" staging "$name")
  fi

  ref="$(local_ref_for "$name")"
  [[ -n $ref ]] || {
    printf 'the chart names no image for %s\n' "$name" >&2
    exit 1
  }

  printf '\n==> %s (%s, target %s)\n' "$ref" "$dockerfile" "$target"
  docker build -q -f "$dockerfile" --target "$target" "${args[@]}" -t "$ref" . >/dev/null

  printf '    importing into %s\n' "$K3S_CONTAINER"
  docker save "$ref" | docker exec -i "$K3S_CONTAINER" ctr -n k8s.io images import - >/dev/null
  printf '    ok\n'
done

# Exactly the references the chart named, looked up one at a time. A pattern
# match over the whole image list also catches the `:v0.1.0-rc.N` images an
# earlier rehearsal left behind, which makes the summary claim images this run
# did not build.
printf '\nin containerd:\n'
missing=0
for entry in "${REFS[@]}"; do
  ref="$(local_ref_for "${entry%%$'\t'*}")"
  if docker exec "$K3S_CONTAINER" ctr -n k8s.io images ls 2>/dev/null |
    awk -v want="docker.io/${ref}" '$1 == want { found = 1 } END { exit !found }'; then
    printf '  %s\n' "$ref"
  else
    printf '  %s  MISSING\n' "$ref"
    missing=1
  fi
done
exit "$missing"
