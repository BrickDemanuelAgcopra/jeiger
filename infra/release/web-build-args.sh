#!/usr/bin/env bash
# The `NEXT_PUBLIC_*` build arguments for one web image in one environment.
#
#   infra/release/web-build-args.sh staging web-consumer
#   NEXT_PUBLIC_API_URL=https://api.staging.jeiger.com
#   NEXT_PUBLIC_SITE_URL=https://staging.jeiger.com
#   NEXT_PUBLIC_CDN_URL=https://img-staging.brisrania.com
#   NEXT_PUBLIC_COLYSEUS_URL=wss://game.staging.jeiger.com
#
# ## Why this renders the chart instead of reading the values file
#
# These four are not values. `_helpers.tpl` DERIVES them — `NEXT_PUBLIC_API_URL`
# is `https://` plus `hosts.api`, `NEXT_PUBLIC_SITE_URL` is the deployable's
# *own* host and so differs per image, and `web-admin` declares only three of
# the four (no game socket; the CDN since TASK-109a, for its CSP). Reading
# `values-<env>.yaml` here would be a second derivation of the same thing, and
# the day the chart's changes it would quietly build a browser bundle that
# disagrees with the server beside it — which is the exact failure PRD §12
# question 196 is about.
#
# So the chart is rendered and the deployable's own ConfigMap is read back. One
# derivation, in `_helpers.tpl`, for both halves of every image.
#
# `NEXT_PUBLIC_MAPS_PUBLIC_KEY` is the one the chart does not carry: it is a
# vendor's publishable key rather than anything derivable from a hostname, so it
# is passed through from the environment when set and omitted when not. Nothing
# reads it yet (`apps/web` only mentions it in a comment about the CAPTCHA site
# key), and an empty build argument is an empty string in the bundle.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly ENVIRONMENT="${1-}"
readonly DEPLOYABLE="${2-}"

require_environment "$ENVIRONMENT"
[[ -n $DEPLOYABLE ]] || die 'usage: web-build-args.sh <staging|prod> <deployable>'
require_cmd helm

# The tag is irrelevant to a hostname and every render needs one, so a fixed
# placeholder keeps this output stable across releases.
rendered="$(helm template jeiger "$(hostpath "$CHART_DIR")" \
  --namespace "$ENVIRONMENT" \
  --values "$(hostpath "$(values_file "$ENVIRONMENT")")" \
  --set 'global.tag=v0.0.0-buildargs' \
  --show-only templates/configmap.yaml)"

# The ConfigMap for this deployable, then its `NEXT_PUBLIC_*` keys. `awk` on the
# document separator rather than a YAML parser, because the input is helm's own
# canonical output — one `---`-separated document per deployable, keys at two
# spaces — and a release script that needs `yq` installed is a release script
# that fails on a runner image change.
args="$(
  printf '%s\n' "$rendered" |
    awk -v want=$'\n  name: '"${DEPLOYABLE}"$'\n' 'BEGIN { RS = "\n---\n" } index($0, want) { print }' |
    sed -n 's/^  \(NEXT_PUBLIC_[A-Z0-9_]*\): "\(.*\)"$/\1=\2/p'
)"

[[ -n $args ]] || die "the rendered chart has no NEXT_PUBLIC_* keys for '${DEPLOYABLE}' in
${ENVIRONMENT}. Is it a \`kind: web\` deployable, and is it enabled?"

printf '%s\n' "$args"

if [[ -n ${NEXT_PUBLIC_MAPS_PUBLIC_KEY-} ]]; then
  printf 'NEXT_PUBLIC_MAPS_PUBLIC_KEY=%s\n' "$NEXT_PUBLIC_MAPS_PUBLIC_KEY"
fi
