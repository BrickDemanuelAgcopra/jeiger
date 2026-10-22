# The jeiger-ci runner image (TASK-148). Built on the CI box by
# `ci-runner.sh host`, never pushed anywhere. One container per job: the
# runner registers once (its credential lives on the host, mounted read-only),
# runs exactly one job (`run.sh --once`) and exits, and systemd starts a fresh
# container. Docker comes from the instance's own docker:dind over a shared
# unix socket — this image has the CLI, not a daemon.
ARG UBUNTU_IMAGE
FROM ${UBUNTU_IMAGE}

ARG RUNNER_VERSION
ARG RUNNER_SHA256
ARG DOCKER_APT_FINGERPRINT

ENV DEBIAN_FRONTEND=noninteractive

# What the workflows' run steps call that a GitHub-hosted image carries
# (git, jq, openssl, curl, zstd for actions/cache, unzip, python3) plus the
# Docker CLI and its buildx/compose plugins from Docker's own repository.
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends \
      ca-certificates curl git gnupg jq openssl python3 sudo tar unzip xz-utils zip zstd \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /tmp/docker.asc \
 && gpg --show-keys --with-colons /tmp/docker.asc | awk -F: '$1=="fpr"{print $10}' | grep -qx "${DOCKER_APT_FINGERPRINT}" \
 && mv /tmp/docker.asc /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
      >/etc/apt/sources.list.d/docker.list \
 && apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends docker-ce-cli docker-buildx-plugin docker-compose-plugin \
 && rm -rf /var/lib/apt/lists/*

# gid 2375 is the group the instance's dockerd gives its socket (--group 2375);
# uid 2000 matches the host's `runner`, which owns the mounted credential.
# Passwordless sudo, inside this container only: the Playwright job installs
# its browser's system packages (`playwright install --with-deps`) as a hosted
# runner would. The container is thrown away after the job.
RUN groupadd --gid 2375 docker \
 && useradd --create-home --uid 2000 --groups docker runner \
 && printf 'runner ALL=(ALL) NOPASSWD:ALL\n' >/etc/sudoers.d/runner \
 && chmod 0440 /etc/sudoers.d/runner \
 && visudo -c -f /etc/sudoers.d/runner

WORKDIR /home/runner/actions-runner
RUN curl -fsSL -o /tmp/runner.tar.gz \
      "https://github.com/actions/runner/releases/download/v${RUNNER_VERSION}/actions-runner-linux-x64-${RUNNER_VERSION}.tar.gz" \
 && echo "${RUNNER_SHA256}  /tmp/runner.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/runner.tar.gz \
 && rm /tmp/runner.tar.gz \
 && ./bin/installdependencies.sh >/dev/null \
 && rm -rf /var/lib/apt/lists/* \
 && chown -R runner:runner /home/runner

COPY --chmod=0755 entrypoint.sh job-started.sh /opt/ci/

ENV DOCKER_HOST=unix:///var/run/dind/docker.sock \
    ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/ci/job-started.sh

USER runner
ENTRYPOINT ["/opt/ci/entrypoint.sh"]
