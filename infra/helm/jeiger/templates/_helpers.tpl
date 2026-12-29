{{/*
Shared naming, labels and — the substantial part — the derivation of every
environment value a deployable declares.

Nothing in `templates/` builds a hostname or a connection URL by hand. Every one
comes out of `jeiger.envSources` below, so "where does `OPENSEARCH_URL` come
from" has exactly one answer and a namespace rename is a one-line change.
*/}}

{{/* ------------------------------------------------------------------ */}}
{{/* Preconditions                                                        */}}
{{/* ------------------------------------------------------------------ */}}

{{/*
Fail loudly and early on the two values that have no safe default.

`required` rather than a default, because both failure modes are expensive:
an unset `global.env` would point the whole release at a namespace called
`-data`, and an unset `global.tag` would either pull `:latest` (which no
deployable publishes) or silently redeploy whatever the chart last remembered.
*/}}
{{- define "jeiger.env" -}}
{{- $env := required "global.env is required and must be `staging` or `prod` — pass -f values-staging.yaml or -f values-prod.yaml." .Values.global.env -}}
{{- if not (has $env (list "staging" "prod")) -}}
{{- fail (printf "global.env must be `staging` or `prod`, got %q." $env) -}}
{{- end -}}
{{- $env -}}
{{- end -}}

{{- define "jeiger.tag" -}}
{{- required "global.tag is required — `--set global.tag=<the release tag>`. The chart deliberately does not default it to its own appVersion." .Values.global.tag -}}
{{- end -}}

{{/* The namespace `infra/k8s/data` deployed the stores into. */}}
{{- define "jeiger.dataNamespace" -}}
{{- default (printf "%s-data" (include "jeiger.env" .)) .Values.global.dataNamespace -}}
{{- end -}}

{{/* `<service>.<namespace>.svc.<clusterDomain>` for a store. */}}
{{- define "jeiger.storeHost" -}}
{{- printf "%s.%s.svc.%s" .service (include "jeiger.dataNamespace" .root) .root.Values.global.clusterDomain -}}
{{- end -}}

{{/* `<service>.<release namespace>.svc.<clusterDomain>` for one of our own. */}}
{{- define "jeiger.appHost" -}}
{{- printf "%s.%s.svc.%s" .service .root.Release.Namespace .root.Values.global.clusterDomain -}}
{{- end -}}

{{/* ------------------------------------------------------------------ */}}
{{/* Names and labels                                                     */}}
{{/* ------------------------------------------------------------------ */}}

{{/*
A deployable's resource name is its image name — `api-core`, `web-consumer` —
and NOT prefixed with the release name.

Deliberate: `API_INTERNAL_URL` is `http://api-core.<ns>.svc…`, and a Service
whose name moved with the release name would make that URL depend on what
somebody typed after `helm install`. One release per namespace is the model, and
`helm lint`'s usual objection to fixed names does not apply when the namespace
is the scope.
*/}}
{{- define "jeiger.name" -}}
{{- .name -}}
{{- end -}}

{{- define "jeiger.commonLabels" -}}
app.kubernetes.io/part-of: jeiger
app.kubernetes.io/managed-by: {{ .root.Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .root.Chart.Name .root.Chart.Version | replace "+" "_" }}
app.kubernetes.io/version: {{ include "jeiger.tag" .root | quote }}
jeiger.com/env: {{ include "jeiger.env" .root }}
{{- end -}}

{{/*
Selector labels — the immutable half.

`app.kubernetes.io/name` and nothing else that changes between releases: a
Deployment's `.spec.selector` is immutable, so a label that carried the chart
version or the image tag would make every upgrade fail with "field is
immutable" and require deleting the Deployment to fix.
*/}}
{{- define "jeiger.selectorLabels" -}}
app.kubernetes.io/name: {{ .name }}
app.kubernetes.io/instance: {{ .root.Release.Name }}
{{- end -}}

{{/*
The two labels P36's NetworkPolicies select on, and the whole reason they are
per-deployable.

  jeiger.com/public: "true"       admits the ingress controller's namespace
  jeiger.com/data-client: "true"  permits egress into `<env>-data`

A pod missing the first cannot be reached by any Ingress; a pod missing the
second cannot open a socket to a database. Both failures look like the
application rather than the policy, which is why `helm-chart.test.ts` asserts
exactly which deployables carry each.
*/}}
{{- define "jeiger.policyLabels" -}}
{{- if .d.labels.public }}
jeiger.com/public: "true"
{{- end }}
{{- if .d.labels.dataClient }}
jeiger.com/data-client: "true"
{{- end }}
{{- end -}}

{{/*
`<registry>/<image>:<tag>` — except for a `kind: web` deployable, whose tag
carries the environment as well.

THAT SUFFIX IS NOT A NAMING CONVENTION, it is Next.js. `next build` inlines
every `NEXT_PUBLIC_*` value into the client bundle, so the three web images are
built per environment by `deploy.yml` (PRD §12 question 196) and
`ghcr.io/brickdemanuelagcopra/web-consumer:v0.1.0` does not exist — `:v0.1.0-staging` and
`:v0.1.0-prod` do. Deriving it here rather than asking a values file to set it
is what makes a web image reference unable to be environment-agnostic by
accident: the mistake it prevents is promoting one artefact from staging to
production and shipping a browser bundle that talks to staging.

Nothing else is suffixed. `api-core` and the three workers read their whole
configuration at runtime, so one image per release is the correct artefact for
them and re-tagging it per environment would only hide that fact.
*/}}
{{- define "jeiger.image" -}}
{{- $d := index .root.Values.deployables .name -}}
{{- $tag := include "jeiger.tag" .root -}}
{{- if eq ($d.kind | default "") "web" -}}
{{- $tag = printf "%s-%s" $tag (include "jeiger.env" .root) -}}
{{- end -}}
{{- printf "%s/%s:%s" (trimSuffix "/" .root.Values.global.registry) .name $tag -}}
{{- end -}}

{{/* The deployables that are switched on, as a sorted list of names. */}}
{{- define "jeiger.enabledNames" -}}
{{- $names := list -}}
{{- range $name, $d := .Values.deployables -}}
{{- if $d.enabled -}}{{- $names = append $names $name -}}{{- end -}}
{{- end -}}
{{- toYaml (sortAlpha $names) -}}
{{- end -}}

{{/* ------------------------------------------------------------------ */}}
{{/* Hostnames                                                            */}}
{{/* ------------------------------------------------------------------ */}}

{{- define "jeiger.host" -}}
{{- $host := index .root.Values.hosts .key -}}
{{- if not $host -}}
{{- fail (printf "hosts.%s is empty — every public surface needs a hostname (see docs/DNS.md)." .key) -}}
{{- end -}}
{{- $host -}}
{{- end -}}

{{/* ------------------------------------------------------------------ */}}
{{/* Environment sources                                                  */}}
{{/* ------------------------------------------------------------------ */}}

{{/*
Every non-secret environment value this chart knows how to derive, for ONE
deployable, as YAML the caller turns back into a dict with `fromYaml`.

The contract with `values.yaml` is: a deployable lists the KEYS it needs, and
this is where each key's value comes from. A key listed there and absent here
stops the render (see `jeiger.configMapData`), which is the failure this shape
exists to produce — a ConfigMap rendered with a missing value would boot a pod
that fails its own schema validation, several minutes later, with a message
about zod rather than about the chart.

`.name` is the deployable, `.d` its values entry, `.root` the chart context.
*/}}
{{- define "jeiger.envSources" -}}
{{- $root := .root -}}
{{- $d := .d -}}
{{- $env := include "jeiger.env" $root -}}
{{- $stores := $root.Values.stores -}}
{{- $paths := $root.Values.paths -}}
{{- $cassandra := include "jeiger.storeHost" (dict "root" $root "service" $stores.cassandra.service) -}}
{{- $opensearch := printf "%s://%s:%s" $stores.opensearch.scheme (include "jeiger.storeHost" (dict "root" $root "service" $stores.opensearch.service)) $stores.opensearch.port -}}
{{- $objectStore := printf "http://%s:%s" (include "jeiger.storeHost" (dict "root" $root "service" $stores.objectStore.service)) $stores.objectStore.port -}}
{{- $apiHost := include "jeiger.host" (dict "root" $root "key" "api") -}}
{{- $consumerHost := include "jeiger.host" (dict "root" $root "key" "consumer") -}}
{{- $corsOrigins := list (printf "https://%s" $consumerHost) (printf "https://%s" (include "jeiger.host" (dict "root" $root "key" "business"))) (printf "https://%s" (include "jeiger.host" (dict "root" $root "key" "admin"))) -}}
{{- range $root.Values.hosts.consumerExtra -}}
{{- $corsOrigins = append $corsOrigins (printf "https://%s" .) -}}
{{- end -}}
{{- $siteHost := $consumerHost -}}
{{- if eq $d.kind "web" -}}
{{- if eq (.name | toString) "web-business" -}}{{- $siteHost = include "jeiger.host" (dict "root" $root "key" "business") -}}{{- end -}}
{{- if eq (.name | toString) "web-admin" -}}{{- $siteHost = include "jeiger.host" (dict "root" $root "key" "admin") -}}{{- end -}}
{{- end -}}

NODE_ENV: {{ $root.Values.global.nodeEnv | quote }}
LOG_LEVEL: {{ $root.Values.global.logLevel | quote }}
PORT: {{ $d.port | quote }}
OTEL_SERVICE_NAME: {{ printf "jeiger-%s" .name | quote }}
OTEL_EXPORTER_OTLP_ENDPOINT: {{ $root.Values.global.otlpEndpoint | quote }}
CORS_ALLOWED_ORIGINS: {{ join "," $corsOrigins | quote }}

DATABASE_POOL_MAX: {{ $stores.postgres.poolMax | quote }}
DATABASE_SSL_CA_PATH: {{ printf "%s/%s" $paths.certDir $root.Values.storeCa.postgres.file | quote }}

CASSANDRA_CONTACT_POINTS: {{ $cassandra | quote }}
CASSANDRA_PORT: {{ $stores.cassandra.port | quote }}
CASSANDRA_LOCAL_DATACENTER: {{ $stores.cassandra.datacenter | quote }}
CASSANDRA_USERNAME: {{ printf "jeiger_%s" $d.role | quote }}
CASSANDRA_KEYSPACE_CORE: {{ $stores.cassandra.keyspaces.core | quote }}
CASSANDRA_KEYSPACE_SOCIAL: {{ $stores.cassandra.keyspaces.social | quote }}
CASSANDRA_KEYSPACE_GAME: {{ $stores.cassandra.keyspaces.game | quote }}
CASSANDRA_KEYSPACE_ANALYTICS: {{ $stores.cassandra.keyspaces.analytics | quote }}

OPENSEARCH_URL: {{ $opensearch | quote }}
{{/*
OpenSearch has TWO roles where PostgreSQL and Cassandra have four.

`internal_users.yml` in `infra/k8s/data/values/opensearch.values.yaml` defines
`jeiger_api` (read/write) and `jeiger_indexer` (write what it indexes, delete
only what it wrote) and nothing else — so `api-worker`, whose AUTH-6 erasure has
to delete a subject's documents, authenticates as `jeiger_api` rather than as a
`jeiger_worker` that does not exist. Deriving this from `role` like the other
two stores would have produced a username OpenSearch rejects, on the one
deployable whose failure is a half-completed erasure.

Emitted only when a deployable names an `opensearchRole`; a deployable that
declares OPENSEARCH_USERNAME without one stops the render.
*/}}
{{- if $d.opensearchRole }}
OPENSEARCH_USERNAME: {{ printf "jeiger_%s" $d.opensearchRole | quote }}
{{- end }}
OPENSEARCH_TLS_REJECT_UNAUTHORIZED: {{ $stores.opensearch.tlsRejectUnauthorized | quote }}
OPENSEARCH_INDEX_PREFIX: {{ default (printf "jeiger-%s" $env) $stores.opensearch.indexPrefix | quote }}
NODE_EXTRA_CA_CERTS: {{ printf "%s/%s" $paths.certDir $root.Values.storeCa.opensearch.file | quote }}

S3_ENDPOINT: {{ $objectStore | quote }}
S3_REGION: {{ $stores.objectStore.region | quote }}
S3_BUCKET_PRIVATE: {{ $stores.objectStore.bucketPrivate | quote }}
S3_BUCKET_PUBLIC: {{ $stores.objectStore.bucketPublic | quote }}
S3_FORCE_PATH_STYLE: {{ $stores.objectStore.forcePathStyle | quote }}
CDN_BASE_URL: {{ printf "https://%s" (include "jeiger.host" (dict "root" $root "key" "cdn")) | quote }}

JWT_ISSUER: {{ printf "https://%s" $apiHost | quote }}
JWT_AUDIENCE: jeiger
JWT_ED25519_PRIVATE_KEY_PATH: {{ printf "%s/jwt.key" $paths.keyDir | quote }}
JWT_ED25519_PUBLIC_KEY_PATH: {{ printf "%s/jwt.pub" $paths.keyDir | quote }}
PII_ENCRYPTION_KEY_PATH: {{ printf "%s/pii.key" $paths.keyDir | quote }}

EMAIL_PROVIDER: {{ $root.Values.platform.email.provider | quote }}
EMAIL_FROM_ADDRESS: {{ $root.Values.platform.email.fromAddress | quote }}
EMAIL_FROM_NAME: {{ $root.Values.platform.email.fromName | quote }}
AI_PROVIDER: {{ $root.Values.platform.ai.provider | quote }}
AI_DEFAULT_MODEL: {{ $root.Values.platform.ai.defaultModel | quote }}
MAPS_PROVIDER: {{ $root.Values.platform.maps.provider | quote }}

{{/*
The two `.well-known` documents' contents, for `web-consumer` only.

Not `NEXT_PUBLIC_*`: both are produced by a Route Handler on the server, so a
team id in the client bundle would be published to every visitor for nothing.
Empty is a coherent value — the routes answer 200 with an empty document, which
is the truth when no app is associated.
*/}}
APPLE_APP_ID: {{ $root.Values.platform.mobile.appleAppId | quote }}
ANDROID_PACKAGE_NAME: {{ $root.Values.platform.mobile.androidPackageName | quote }}
ANDROID_CERT_FINGERPRINTS: {{ $root.Values.platform.mobile.androidCertFingerprints | quote }}
CALLS_JITSI_ORIGIN: {{ $root.Values.platform.calls.jitsiOrigin | quote }}
{{/* TASK-109a2 · ASVS 2.1.7: the breached-password range API (q180). */}}
PWNED_PASSWORDS_URL: {{ $root.Values.platform.security.pwnedPasswordsUrl | quote }}

{{/*
P90b · `CMS-1` (ADR-116 §4, PRD §12 q732): where `api-worker` pushes a
publish's cache tags. The HEADLESS `<web-consumer>-pods` Service, never the
ordinary one: `CmsRevalidationPusher` resolves this host to every address and
POSTs to each, and a ClusterIP name resolves to one virtual address that
reaches one pod at random — which would revalidate one pod's `"use cache"` and
leave the rest serving the old text until their `cacheLife` ran out.
*/}}
CMS_REVALIDATE_URL: {{ printf "http://%s:%s/api/revalidate" (include "jeiger.appHost" (dict "root" $root "service" "web-consumer-pods")) (index $root.Values.deployables "web-consumer" "port" | toString) | quote }}

COLYSEUS_URL: {{ printf "ws://%s:%s" (include "jeiger.appHost" (dict "root" $root "service" "colyseus")) (index $root.Values.deployables "colyseus" "port" | toString) | quote }}
COLYSEUS_RECONNECT_SECONDS: {{ $root.Values.platform.game.reconnectSeconds | quote }}
GAME_HEARTBEAT_SECONDS: {{ $root.Values.platform.game.heartbeatSeconds | quote }}
GAME_STATE_POLL_SECONDS: {{ $root.Values.platform.game.statePollSeconds | quote }}

{{/*
The Next.js server half. `API_INTERNAL_URL` stays inside the cluster — a web
pod that called its own public hostname would leave the cluster, cross the
ingress and come back, paying TLS twice and depending on public DNS to render
a page.

The four `NEXT_PUBLIC_*` values are ALSO baked into the client bundle at BUILD
time by `infra/docker/web.Dockerfile`, so setting them here governs only what
the server sees. PRD §12 carries the consequence: one image cannot serve both
environments' browsers.
*/}}
API_INTERNAL_URL: {{ printf "http://%s:%s" (include "jeiger.appHost" (dict "root" $root "service" "api-core")) (index $root.Values.deployables "api-core" "port" | toString) | quote }}
NEXT_PUBLIC_API_URL: {{ printf "https://%s" $apiHost | quote }}
NEXT_PUBLIC_SITE_URL: {{ printf "https://%s" $siteHost | quote }}
NEXT_PUBLIC_CDN_URL: {{ printf "https://%s" (include "jeiger.host" (dict "root" $root "key" "cdn")) | quote }}
NEXT_PUBLIC_COLYSEUS_URL: {{ printf "wss://%s" (include "jeiger.host" (dict "root" $root "key" "game")) | quote }}
{{/* TASK-252 · q1480: where the consumer site's `/for-business` sends a merchant to sign up. Read at request time, so no build argument. */}}
BUSINESS_SITE_URL: {{ printf "https://%s" (include "jeiger.host" (dict "root" $root "key" "business")) | quote }}
{{/* TASK-336: where the organization console's link to the public brand page goes. Read at request time, so no build argument. */}}
CONSUMER_SITE_URL: {{ printf "https://%s" $consumerHost | quote }}
{{- end -}}

{{/*
The `data:` of one deployable's ConfigMap: its declared keys, each looked up in
`jeiger.envSources`, plus any `extraEnv` a values file adds verbatim.

A declared key with no source is `fail`, not an empty string — see the note on
`jeiger.envSources`.

## The two keys that are dropped when there is no store CA to point at

`DATABASE_SSL_CA_PATH` and `NODE_EXTRA_CA_CERTS` both name a file inside
`paths.certDir`, and that directory is a volume mounted only when the deployable
carries `storeCa: true` AND the cluster-wide `storeCa.enabled` is on. When either
is off, emitting the keys anyway hands a pod the absolute path of a file the
chart deliberately did not mount — and the pod dies at boot with

    ENOENT … open '/run/jeiger/certs/postgres-ca.crt'

which reads like a broken image rather than a values combination. P41b found it
that way, on `indexer` and `notification-worker`, and P39's rehearsal overlay had
already been working around it: `values-local.yaml` restates `api-core`'s entire
thirty-key `configKeys` list for the sole purpose of leaving these two out.

Dropped rather than `fail`ed, because `storeCa: false` is a legitimate,
documented state — every `kind: web` deployable ships that way, since a Next.js
server reaches no store directly — and a render that refused it would refuse the
default values file.
*/}}
{{- define "jeiger.configMapData" -}}
{{- $sources := include "jeiger.envSources" . | fromYaml -}}
{{- $name := .name -}}
{{- $d := .d -}}
{{- $hasStoreCa := and $.root.Values.storeCa.enabled $d.storeCa -}}
{{- $caKeys := list "DATABASE_SSL_CA_PATH" "NODE_EXTRA_CA_CERTS" -}}
{{- range concat (default (list) $d.configKeys) (default (list) $d.runtimeKeys) | sortAlpha }}
{{- if and (not $hasStoreCa) (has . $caKeys) }}
{{- continue }}
{{- end }}
{{- if not (hasKey $sources .) }}
{{- fail (printf "deployable %s declares %s but templates/_helpers.tpl has no source for it. Add the derivation to `jeiger.envSources`." $name .) }}
{{- end }}
{{ . }}: {{ get $sources . | quote }}
{{- end }}
{{- range $key, $value := default (dict) $d.extraEnv }}
{{ $key }}: {{ $value | quote }}
{{- end }}
{{- /*
The enforced CSP's rollback (TASK-109a2, PRD §12 q118): `cspReportOnly: true` on a
web deployable puts its browser policy back on Report-Only, released through
deploy.yml like any other values change. The key is absent unless the value is
set, so nothing about the enforced default depends on a string a ConfigMap holds.
*/ -}}
{{- if $d.cspReportOnly }}
{{- if ne $d.kind "web" }}
{{- fail (printf "deployable %s sets cspReportOnly, but only a `kind: web` deployable sends a CSP" $name) }}
{{- end }}
CSP_REPORT_ONLY: "true"
{{- end }}
{{- end -}}

{{/*
`envFrom` for a workload: the deployable's ConfigMap, then its Secret.

Order matters and this one is deliberate — a later source wins, so a key present
in both resolves to the Secret. That is the safe direction: an operator who
sealed a value meant it, and a ConfigMap can never override it.
*/}}
{{- define "jeiger.envFrom" -}}
- configMapRef:
    name: {{ .name }}
- secretRef:
    name: {{ .d.secretName }}
{{- end -}}

{{/* ------------------------------------------------------------------ */}}
{{/* Volumes                                                              */}}
{{/* ------------------------------------------------------------------ */}}

{{/*
`/tmp` is an emptyDir on node disk, not a tmpfs.

Every image runs with a read-only root filesystem, and `/tmp` is the one
directory conceded — `infra/docker/docker-compose.apps.yml` makes the same
concession for the same reason. Node's own temporary directory is where
multipart uploads and transcodes land (`MEDIA_TMP_DIR` defaults to it), so
`medium: Memory` would charge a 512 MB video against the pod's memory limit and
OOM-kill it. `sizeLimit` is what stops a runaway transcode filling the node.
*/}}
{{- define "jeiger.volumes" -}}
- name: tmp
  emptyDir:
    sizeLimit: {{ .d.tmpSizeLimit }}
{{- if .d.keyMaterial }}
- name: key-material
  secret:
    secretName: {{ .root.Values.secrets.keyMaterial }}
    {{- with .d.keyMaterialItems }}
    # Only these files are projected. A key the process does not need is a key
    # it cannot leak (colyseus: the public half alone).
    items:
      {{- range . }}
      - key: {{ . }}
        path: {{ . }}
      {{- end }}
    {{- end }}
    # 0440, not 0400: a Secret volume's files are owned by root and the group
    # the kubelet sets from `fsGroup`, so the group read bit is the one the
    # process actually uses. At 0400 the mount is present and unreadable.
    defaultMode: 0440
{{- end }}
{{- if .d.storeCa }}
- name: store-ca
  configMap:
    name: {{ .root.Values.storeCa.configMap }}
    defaultMode: 0444
{{- end }}
{{- end -}}

{{- define "jeiger.volumeMounts" -}}
- name: tmp
  mountPath: /tmp
{{- if .d.keyMaterial }}
- name: key-material
  mountPath: {{ .root.Values.paths.keyDir }}
  readOnly: true
{{- end }}
{{- if .d.storeCa }}
- name: store-ca
  mountPath: {{ .root.Values.paths.certDir }}
  readOnly: true
{{- end }}
{{- end -}}

{{/* ------------------------------------------------------------------ */}}
{{/* Probes                                                               */}}
{{/* ------------------------------------------------------------------ */}}

{{/*
Liveness and readiness, per kind — and NONE for a worker or the Colyseus
placeholder, which is a decision rather than an omission.

`api`  Terminus (PDD §16). The two answer different questions and the split is
       load-bearing: `/health/live` touches nothing external, because a liveness
       probe that checked the database would turn a database blip into a rolling
       restart of every pod. `/health/ready` is where the four store indicators
       attach, and a failure there only removes the pod from the Service.
`web`  `/api/health`, which P28 added for exactly this and which deliberately
       does not call the API — a web tier that went unready during an API
       incident would take the sign-in page down with it.
`worker`, `game`  nothing listens. `infra/docker/README.md` states the rule this
       follows: "a `HEALTHCHECK`, or an explicit `HEALTHCHECK NONE` where there
       is no surface to probe. A probe that always passes is worse than none,
       because it reports health it never checked." Both images ship
       `HEALTHCHECK NONE` for the same reason. A container that is running is
       Ready, and a crashed process is restarted by the kubelet either way.
*/}}
{{- define "jeiger.probes" -}}
{{- if eq .d.kind "api" }}
livenessProbe:
  httpGet:
    path: /api/v1/health/live
    port: http
  initialDelaySeconds: 20
  periodSeconds: 15
  timeoutSeconds: 5
  failureThreshold: 3
readinessProbe:
  httpGet:
    path: /api/v1/health/ready
    port: http
  initialDelaySeconds: 10
  periodSeconds: 10
  timeoutSeconds: 5
  # Three failures removes the pod from the Service; one is a blip.
  failureThreshold: 3
# Boot opens four store connections and applies index templates. A startup
# probe is what lets the liveness probe stay impatient afterwards without
# killing a pod that is merely still starting.
#
# The budget is 24 x 5 s = 120 s (TASK-108x), set from a measurement. On a
# busy node a pod gets its CPU request, not its limit, so boot was measured
# on the api-core image at --cpus=0.2 (staging's 200m request): about 48 s
# to /health/live. Before TASK-108x narrowed the OpenTelemetry ESM hook it
# was 96 s, and staging rc.7 pods took 92-116 s and were killed by this
# probe. 120 s is 2.5x the measured figure; helm-chart.test.ts holds the
# budget to at least twice it.
startupProbe:
  httpGet:
    path: /api/v1/health/live
    port: http
  periodSeconds: 5
  failureThreshold: 24
{{- else if eq .d.kind "web" }}
livenessProbe:
  httpGet:
    path: /api/health
    port: http
  initialDelaySeconds: 10
  periodSeconds: 15
  timeoutSeconds: 5
  failureThreshold: 3
readinessProbe:
  httpGet:
    path: /api/health
    port: http
  initialDelaySeconds: 5
  periodSeconds: 10
  timeoutSeconds: 5
  failureThreshold: 3
{{- end }}
{{- end -}}

{{/* ------------------------------------------------------------------ */}}
{{/* The migration hook's own environment                                 */}}
{{/* ------------------------------------------------------------------ */}}

{{/*
The three values that differ between a migration step and the API it shares a
ConfigMap with. `env` overrides `envFrom` for the same key, which is what makes
this work without a second ConfigMap.

`ALLOW_REMOTE_MIGRATIONS` is the whole reason this helper exists, and
`helm-chart.test.ts` asserts it appears nowhere else in the chart — see the
header of `migrations-job.yaml`.

`OTEL_SERVICE_NAME` is its own so a migration's spans are not filed under
`jeiger-api-core`, where they would look like an API request that took four
minutes.
*/}}
{{- define "jeiger.migrationEnv" -}}
- name: ALLOW_REMOTE_MIGRATIONS
  value: "true"
- name: OTEL_SERVICE_NAME
  value: jeiger-migrate
{{- end -}}

{{/* ------------------------------------------------------------------ */}}
{{/* The staging seed hook's own environment                              */}}
{{/* ------------------------------------------------------------------ */}}

{{/*
The seed hook's overrides (P41 · TASK-041a).

`ALLOW_REMOTE_MIGRATIONS` for the same reason the migration job sets it: the
shared `standalone-data-source.ts` guard refuses a non-local host, and in-cluster
the host is correctly not local.

`STAGING_SEED_ALLOW` is one of `staging-seed.guard.ts`'s two runtime refusals,
and this is the **only** place in the chart that sets it — `helm-chart.test.ts`
asserts that, because a values file is one `--set` away from being wrong and the
guard is worth more than a convention. `JEIGER_ENV` is the other, and the `fail`
above is the third control: a `prod` release does not render this hook, it
refuses to template at all.

`STAGING_SEED_SECRET` is a `secretKeyRef` on a Secret that exists only in
staging. `optional: false` on purpose: a seed that ran with no secret would fail
inside the script anyway, and a pod that will not start says so in
`kubectl describe` rather than in a log somebody has to go and read.

`STAGING_SEED_WEB_BASE_URL` is derived from the same `jeiger.host` helper the
consumer Ingress uses, so it cannot name a host this environment does not serve.
Without it the seed leaves `notification.web_base_url` at its shipped
`https://jeiger.com` — which is production, and every link staging sends would
point there.
*/}}
{{- define "jeiger.seedEnv" -}}
{{- $root := .root -}}
{{- if eq (include "jeiger.env" $root) "prod" -}}
{{- fail "seed.enabled is true for a prod release. `db:seed:staging` creates a Super Admin whose password is derivable from STAGING_SEED_SECRET; the hook is refused at render time so that `--set seed.enabled=true` against production cannot produce a Job." -}}
{{- end -}}
- name: ALLOW_REMOTE_MIGRATIONS
  value: "true"
- name: STAGING_SEED_ALLOW
  value: "true"
{{/*
The chart's own environment, which is what `staging-seed.guard.ts` keys on.

NOT `NODE_ENV`: that is `production` in staging too (`global.nodeEnv`), because
that is what puts Node itself in production mode. A guard keyed on it would
refuse the staging seed on every release.
*/}}
- name: JEIGER_ENV
  value: {{ include "jeiger.env" $root | quote }}
- name: STAGING_SEED_WEB_BASE_URL
  value: {{ printf "https://%s" (include "jeiger.host" (dict "root" $root "key" "consumer")) | quote }}
- name: OTEL_SERVICE_NAME
  value: jeiger-seed
- name: STAGING_SEED_SECRET
  valueFrom:
    secretKeyRef:
      name: {{ $root.Values.seed.secretName | quote }}
      key: STAGING_SEED_SECRET
{{- end -}}

{{/*
The ClusterTriggerAuthentication and the Secret it reads, which share a name.

Per environment, because the object is cluster-scoped and shared by every
release on the cluster while `staging-data` and `prod-data` have different
Redis passwords.
*/}}
{{- define "jeiger.kedaAuthName" -}}
{{- default (printf "jeiger-redis-%s" (include "jeiger.env" .)) .Values.keda.authenticationName -}}
{{- end -}}
