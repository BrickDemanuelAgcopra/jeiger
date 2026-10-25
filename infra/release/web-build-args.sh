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

# TASK-191 (PRD §12 q475): Stripe Elements' publishable key, for the two images
# that render Elements — the consumer site's gift checkout and the dashboard's
# billing card form. Per environment, because staging and production are
# different Stripe accounts or modes: `STRIPE_PUBLISHABLE_KEY_STAGING` /
# `STRIPE_PUBLISHABLE_KEY_PROD`, which deploy.yml passes from the repository
# variables of those names. Unset, the argument is omitted and the image says
# payments are not available, as before. A value is refused unless it is shaped
# like a publishable key: whatever is passed here is printed into every
# visitor's JavaScript, so a secret key pasted into the variable must fail the
# build rather than ship.
case "$DEPLOYABLE" in
  web-consumer | web-business)
    case "$ENVIRONMENT" in
      staging) stripe_pk="${STRIPE_PUBLISHABLE_KEY_STAGING-}" ;;
      prod) stripe_pk="${STRIPE_PUBLISHABLE_KEY_PROD-}" ;;
    esac
    if [[ -n ${stripe_pk-} ]]; then
      [[ $stripe_pk =~ ^pk_(test|live)_[0-9A-Za-z]{16,}$ ]] ||
        die "STRIPE_PUBLISHABLE_KEY_${ENVIRONMENT^^} is not shaped like a publishable key (pk_test_… or pk_live_…); nothing is built with it."
      printf 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=%s\n' "$stripe_pk"
    fi
    ;;
esac
