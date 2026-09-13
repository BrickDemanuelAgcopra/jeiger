# syntax=docker/dockerfile:1.19
# ---------------------------------------------------------------------------
# The Prometheus JMX exporter, as a sidecar image for Cassandra (P40 · PDD §17).
#
# WHY THIS FILE EXISTS. PDD §17's Data stores row asks for "Cassandra
# compaction/latency". Those are JMX MBeans, and there is no Cassandra exporter to
# install: the standard reader is Prometheus's own `jmx_exporter`, which is a jar.
# The images that package it are:
#
#   bitnami/jmx-exporter          ONLY `latest` is published. The repository moved
#                                 to a paid tier in 2025 and the free path now
#                                 carries a single mutable tag — measured, not
#                                 assumed (`docker manifest inspect` and the Hub
#                                 tag API both agree). ADR-044 §3 hit exactly this
#                                 with Bitnami's PostgreSQL images.
#   sscaling/jmx-prometheus-...   unmaintained; last release predates Cassandra 5.
#   criteord/cassandra_exporter   a different project, also unmaintained.
#
# Pinning an exact version is a CLAUDE.md requirement, so JEIGER builds this
# instead: a JRE, plus the official standalone jar at a checksum resolved from the
# release's own `.sha256` file. Nothing else.
#
# WHY IT IS NOT IN infra/docker/. That directory is the eight PDD §16 deployables,
# and `apps/api/test/infra/dockerfiles.test.ts` asserts exactly that list and that
# every Dockerfile there ends `USER node`. This is neither a deployable nor a Node
# process — it is a store sidecar. The same argument `postgis.Dockerfile` makes.
#
# HOW IT READS CASSANDRA. `standalone` mode, connecting to `127.0.0.1:7199`.
# Cassandra's JMX is `LOCAL_JMX=yes` — bound to loopback, no authentication — and a
# SIDECAR SHARES THE POD'S NETWORK NAMESPACE, so the exporter can reach it and
# nothing outside the pod can. That is the whole reason this is a sidecar rather
# than a Deployment: exposing JMX over the network to scrape it from elsewhere
# would mean an unauthenticated remote-code-execution surface on the database
# (`base/cassandra/maintenance.yaml` makes the same point about `nodetool`).
#
# BUILD (with images/build-jmx-exporter.sh, or by hand from this directory):
#   docker build -f infra/k8s/data/images/jmx-exporter.Dockerfile \
#     -t jeiger/jmx-exporter:1.6.0 infra/k8s/data/images
# ---------------------------------------------------------------------------

# eclipse-temurin:21-jre-alpine-3.24, resolved to its multi-architecture index
# digest. A JRE, not a JDK: the jar is prebuilt and nothing here compiles.
# Java 21 because jmx_exporter 1.x requires 11 or newer and 21 is the current LTS.
# build-jmx-exporter.sh passes this in from ../versions.env, so the two cannot
# drift.
ARG JMX_EXPORTER_BASE_IMAGE=eclipse-temurin:21-jre-alpine-3.24@sha256:974b08960c5d96694c780e65b2d5705268ab1e1ca1a0dd0caf4ba6c3fe34d699

FROM ${JMX_EXPORTER_BASE_IMAGE} AS exporter

ARG JMX_EXPORTER_VERSION=1.6.0
ARG JMX_EXPORTER_JAR_URL=https://github.com/prometheus/jmx_exporter/releases/download/1.6.0/jmx_prometheus_standalone-1.6.0.jar
ARG JMX_EXPORTER_JAR_SHA256=6314f19186eb97023d424f5bdf108269fd86dbb0c70f65809b4d8751d68842b9

# `ADD --checksum` verifies before the layer is committed, so a tampered or
# truncated download fails the BUILD rather than producing an image that starts and
# misbehaves. It also needs no curl in the final image.
#
# The `standalone` jar, not `javaagent`: the agent form has to be loaded into
# Cassandra's own JVM, which would mean editing `JVM_EXTRA_OPTS` on the database
# and sharing its heap. A separate process that talks JMX over loopback cannot
# affect Cassandra's garbage collection, and an exporter that OOMs takes only
# itself down.
#
# THE DIRECTORY IS CREATED FIRST, AND BOTH PERMISSION LINES ARE LOAD-BEARING.
# `ADD` from a remote URL creates the file mode 0600 AND any parent directory it
# has to make mode 0700, both owned by root — so with the `USER 65534` below the
# container starts and fails with
#
#   Error: Unable to access jarfile /opt/jmx-exporter/jmx_prometheus_standalone.jar
#
# Measured, not assumed, and twice over: the first build of this file hit the file
# mode, and fixing that with `--chmod=0644` alone left the directory unreadable
# (`ls -l` showed `-????????? ?`). `build-jmx-exporter.sh`'s verification step is
# what caught both, rather than a CrashLoopBackOff in a data namespace.
RUN mkdir -p /opt/jmx-exporter && chmod 0755 /opt/jmx-exporter

ADD --checksum=sha256:${JMX_EXPORTER_JAR_SHA256} --chmod=0644 \
    ${JMX_EXPORTER_JAR_URL} \
    /opt/jmx-exporter/jmx_prometheus_standalone.jar

# Proof, in the build log, that the artefact is what it claims to be. A wrong jar
# passes the checksum only if versions.env is wrong about both — but a jar that is
# the right bytes and the wrong SHAPE (an agent instead of a standalone) fails
# here, at build time, rather than at pod start.
RUN set -eux; \
    test -s /opt/jmx-exporter/jmx_prometheus_standalone.jar; \
    unzip -p /opt/jmx-exporter/jmx_prometheus_standalone.jar META-INF/MANIFEST.MF \
      | grep -E 'Main-Class|Implementation-Version' || true; \
    unzip -l /opt/jmx-exporter/jmx_prometheus_standalone.jar \
      | grep -q 'io/prometheus/jmx/JmxScraper.class'

# An unprivileged, well-known non-root uid. 65534 is `nobody` on Alpine, and the
# `restricted` Pod Security Standard needs runAsNonRoot to be satisfiable — the
# StatefulSet sets it explicitly as well, but an image whose default user is root
# is one `securityContext` omission away from being rejected at admission.
#
# Numeric rather than a name, because the kubelet's runAsNonRoot check cannot
# resolve a name and refuses the pod when it cannot ("container has runAsNonRoot
# and image has non-numeric user").
USER 65534

EXPOSE 9404

# Overridden by the StatefulSet, which passes the port and the config path. Here
# so `docker run` on this image says what it wants rather than silently doing
# nothing, and so the jar path is recorded in one place.
ENTRYPOINT ["java", "-jar", "/opt/jmx-exporter/jmx_prometheus_standalone.jar"]

# The StatefulSet's readiness probe owns this question; a container-level
# HEALTHCHECK would be a second, quieter opinion about it.
HEALTHCHECK NONE

LABEL org.opencontainers.image.title="JEIGER Prometheus JMX exporter (Cassandra sidecar)" \
      org.opencontainers.image.description="prometheus/jmx_exporter standalone, for the Cassandra StatefulSet in infra/k8s/data. See infra/k8s/data/images/jmx-exporter.Dockerfile." \
      org.opencontainers.image.source="https://github.com/prometheus/jmx_exporter" \
      org.opencontainers.image.licenses="Apache-2.0"
