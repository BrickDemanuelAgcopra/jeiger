#!/usr/bin/env bash
# The image build matrix for one release, as JSON.
#
#   infra/release/build-matrix.sh --tag v0.1.0-rc.1 --staging
#   infra/release/build-matrix.sh --tag v0.1.0 --staging --prod --sha "$GITHUB_SHA"
#
# `deploy.yml`'s `images` job is `strategy.matrix.image: fromJSON(this)`. It is
# a script rather than twenty lines of shell inside a `run:` block so that it
# can be run — and tested — without pushing a tag.
#
# ## The one decision it encodes
#
# **The five runtime-configured images appear once; the three Next.js images
# appear once per environment.**
#
# `api-core`, `api-worker`, `notification-worker`, `indexer` and `colyseus`
# read their whole configuration from the cluster at boot, so one artefact is
# promoted from staging to production unchanged — which is what makes "we
# tested exactly this" a true statement rather than a hopeful one.
#
# `next build` inlines every `NEXT_PUBLIC_*` value into the client bundle, so a
# web image promoted the same way would serve production visitors a bundle that
# talks to staging (PRD §12 question 196). They are therefore built twice, and
# their tags carry `-staging` / `-prod` so that the two artefacts cannot be
# confused for one another — `image-refs.sh` derives those references from the
# chart, so the tag that is pushed is by construction the tag that is pulled.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

TAG=''
SHA=''
declare -a ENVIRONMENTS=()

while (($#)); do
  case "$1" in
    --tag)
      TAG="${2-}"
      shift 2
      ;;
    --sha)
      SHA="${2-}"
      shift 2
      ;;
    --staging)
      ENVIRONMENTS+=(staging)
      shift
      ;;
    --prod)
      ENVIRONMENTS+=(prod)
      shift
      ;;
    *) die "unknown argument: $1" ;;
  esac
done

require_release_tag "$TAG"
require_cmd helm jq
((${#ENVIRONMENTS[@]})) || die 'name at least one of --staging and --prod.'

readonly MANIFEST="${REPO_ROOT}/infra/docker/images.json"
entries='[]'
declare -A BUILT=()

for environment in "${ENVIRONMENTS[@]}"; do
  refs="$(mktemp)"
  "${REPO_ROOT}/infra/release/image-refs.sh" "$environment" "$TAG" >"$refs"

  while IFS=$'\t' read -r name ref; do
    [[ -n $name ]] || continue
    per_env="$(jq -r --arg n "$name" '.[] | select(.name == $n) | .perEnvironment' "$MANIFEST")"

    # A shared image is built by whichever environment asks first, and then
    # never again in this run.
    if [[ $per_env == 'false' ]]; then
      [[ -n ${BUILT[$name]-} ]] && continue
      BUILT[$name]=1
    fi

    build_args="$(jq -r --arg n "$name" \
      '.[] | select(.name == $n) | [.buildArgs | to_entries[] | "\(.key)=\(.value)"] | join("\n")' \
      "$MANIFEST")"
    if [[ $per_env == 'true' ]]; then
      # Assigned on its own line so a refusal (TASK-191: a publishable key that
      # is not one) stops the matrix: inside printf's arguments its exit status
      # would be printf's, and the image would build without the key.
      web_args="$("${REPO_ROOT}/infra/release/web-build-args.sh" "$environment" "$name")"
      build_args="$(printf '%s\n%s' "$build_args" "$web_args")"
    fi

    # A second, immutable tag naming the commit. The version tag is what the
    # chart pulls; this is what an incident uses to ask "which commit is
    # actually running" without having to trust that a tag was never moved.
    sha_ref=''
    if [[ -n $SHA ]]; then
      sha_ref="${ref%:*}:sha-${SHA:0:12}"
      [[ $per_env == 'true' ]] && sha_ref="${sha_ref}-${environment}"
    fi

    entries="$(jq -c \
      --arg name "$name" \
      --arg environment "$environment" \
      --arg ref "$ref" \
      --arg shaRef "$sha_ref" \
      --arg buildArgs "$build_args" \
      --slurpfile manifest "$MANIFEST" \
      '. + [{
         name: $name,
         environment: $environment,
         ref: $ref,
         shaRef: $shaRef,
         buildArgs: $buildArgs,
         dockerfile: ($manifest[0] | map(select(.name == $name)) | .[0].dockerfile),
         target: ($manifest[0] | map(select(.name == $name)) | .[0].target)
       }]' <<<"$entries")"
  done <"$refs"
  rm -f "$refs"
done

jq -c . <<<"$entries"
