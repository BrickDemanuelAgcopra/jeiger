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
ARG GH_KEYRING_SHA256
ARG KUBECTL_VERSION
ARG KUBECTL_SHA256

ENV DEBIAN_FRONTEND=noninteractive

# What the workflows' run steps and the tests they run call that a GitHub-hosted
# image carries (git, jq, openssl, curl, zstd for actions/cache, unzip, python3;
# ffmpeg/ffprobe, whose real-binary tests in transcode.test.ts skip without them;
# gh, which ci.yml's `changes` job calls; kubectl for `kubectl kustomize`;
# libatomic1, which pnpm/action-setup's standalone @pnpm/exe binary links), plus
# the Docker CLI and its buildx/compose plugins from Docker's own repository.
RUN apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends \
      ca-certificates curl ffmpeg git gnupg jq libatomic1 openssl python3 sudo tar unzip xz-utils zip zstd \
 && install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /tmp/docker.asc \
 && gpg --show-keys --with-colons /tmp/docker.asc | awk -F: '$1=="fpr"{print $10}' | grep -qx "${DOCKER_APT_FINGERPRINT}" \
 && mv /tmp/docker.asc /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
      >/etc/apt/sources.list.d/docker.list \
 && apt-get update -qq \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /tmp/gh.gpg \
 && echo "${GH_KEYRING_SHA256}  /tmp/gh.gpg" | sha256sum -c - \
 && mv /tmp/gh.gpg /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      >/etc/apt/sources.list.d/github-cli.list \
 && apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends docker-ce-cli docker-buildx-plugin docker-compose-plugin gh \
 && curl -fsSL -o /usr/local/bin/kubectl "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/amd64/kubectl" \
 && echo "${KUBECTL_SHA256}  /usr/local/bin/kubectl" | sha256sum -c - \
 && chmod 0755 /usr/local/bin/kubectl \
 && rm -rf /var/lib/apt/lists/*

# gid 2375 is the group the instance's dockerd gives its socket (--group 2375);
# uid 2000 matches the host's `runner`, which owns the mounted credential.
# Passwordless sudo, inside this container only: the Playwright job installs
# its browser's system packages (`playwright install --with-deps`) as a hosted
# runner would. The container is thrown away after the job.
RUN groupadd --gid 2375 docker \
 && useradd --create-home --uid 2000 --groups docker runner \
 && install -d -o runner -g runner /home/runner/ci-cache \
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

# What a job downloads and a hosted runner would fetch again every time: Node
# from setup-node, Playwright's browsers. One volume per instance at ci-cache
# (instance.sh), so they outlive the container that is thrown away after every
# job; job-started.sh caps its size. pnpm's package store is not on it: pnpm
# hard-links from the store into node_modules only within one filesystem, and a
# volume is another mount than _work, so every install copied every file. It is
# _work/.pnpm-store instead — the same host directory as the checkout, kept by
# entrypoint.sh's wipe and capped by job-started.sh.
#
# Turbo's local cache likewise (TASK-148b): _work/.turbo-cache, kept by the wipe,
# so a pull request's job replays what an earlier job on this instance built or
# tested from the same inputs. turbo evicts the oldest entries past
# TURBO_CACHE_MAX_SIZE itself; job-started.sh empties it past 15 GiB besides.
# ci.yml points TURBO_CACHE_DIR there, for a pull request only — not this image,
# so a workflow that does not know the rule never reads it.
ENV DOCKER_HOST=unix:///var/run/dind/docker.sock \
    ACTIONS_RUNNER_HOOK_JOB_STARTED=/opt/ci/job-started.sh \
    RUNNER_TOOL_CACHE=/home/runner/ci-cache/toolcache \
    AGENT_TOOLSDIRECTORY=/home/runner/ci-cache/toolcache \
    npm_config_store_dir=/home/runner/actions-runner/_work/.pnpm-store \
    TURBO_CACHE_MAX_SIZE=10GB \
    PLAYWRIGHT_BROWSERS_PATH=/home/runner/ci-cache/ms-playwright

USER runner
ENTRYPOINT ["/opt/ci/entrypoint.sh"]
