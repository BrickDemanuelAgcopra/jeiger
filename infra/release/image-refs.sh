#!/usr/bin/env bash
# The exact image references one environment's release will pull.
#
#   infra/release/image-refs.sh staging v0.1.0-rc.1
#   api-core            ghcr.io/brickdemanuelagcopra/api-core:v0.1.0-rc.1
#   web-consumer        ghcr.io/brickdemanuelagcopra/web-consumer:v0.1.0-rc.1-staging
#   …
#
# ## Why the chart is asked rather than told
#
# `deploy.yml` pushes to whatever this prints. The alternative — a registry in a
# repository variable and a tag assembled in YAML — is two derivations of one
# fact, and the failure it produces is the worst kind: `helm upgrade` succeeds,
# the pods go to `ImagePullBackOff`, and the error names a tag nobody wrote
# down anywhere. Here the chart decides, `global.registry` in
# `infra/helm/jeiger/values.yaml` is the single source for the registry, and
# `jeiger.image` is the single source for the `-<env>` suffix on a web image.
#
# It also means a release pushing to the wrong registry is impossible: if the
# repository is not under the owner `global.registry` names, the push fails at
# `docker login` rather than months later at a pull.

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

readonly ENVIRONMENT="${1-}"
readonly TAG="${2-}"

require_environment "$ENVIRONMENT"
require_release_tag "$TAG"
require_cmd helm jq

rendered="$(helm template jeiger "$(hostpath "$CHART_DIR")" \
  --namespace "$ENVIRONMENT" \
  --values "$(hostpath "$(values_file "$ENVIRONMENT")")" \
  --set "global.tag=${TAG}")"

# Only the deployables' own images. The rendered output also carries the
# `alpine/k8s` tool image the store-CA hook runs, which is a third party's
# release and nothing this pipeline builds.
while read -r name; do
  # Every distinct reference, not the first one: two objects pulling the same
  # image at two different tags is a rendering bug worth failing on, and the
  # migration hook runs `api-core` three times so the duplicates are expected.
  refs="$(printf '%s\n' "$rendered" | sed -n "s#^ *image: \(.*/${name}:.*\)\$#\1#p" | sort -u)"
  [[ -n $refs ]] || die "the chart renders no image for '${name}' in ${ENVIRONMENT}.
Is the deployable disabled, or has it been renamed in infra/docker/images.json?"
  [[ $refs == *$'\n'* ]] &&
    die "the chart renders '${name}' at more than one reference in ${ENVIRONMENT}:
${refs}"
  printf '%s\t%s\n' "$name" "$refs"
done < <(jq -r '.[] | select(.buildable) | .name' "${REPO_ROOT}/infra/docker/images.json")
