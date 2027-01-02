# Build image for the Linux x64 server/CLI archive, and for running the tests on an arm64 machine
# (the image is then arm64; nothing we publish is built on one). It mirrors upstream's ubuntu-24.04
# release runner so nothing has to be installed on the host: the exact engines.node (the single-executable
# build refuses any other), Rust for the resource monitor, and patchelf for the archive.
# By its digest: the tag is another image every few weeks.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

ARG NODE_VERSION
ARG VP_VERSION
# From 1.8.0 the vite-plus npm package no longer downloads pnpm: `vp install` runs the pnpm on
# PATH (its docs/guide/ci.md). So the image carries the pnpm that package.json pins.
ARG PNPM_VERSION

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git xz-utils build-essential pkg-config patchelf libatomic1 python3 \
 && rm -rf /var/lib/apt/lists/*

RUN set -eux; \
    case "$(dpkg --print-architecture)" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) exit 1 ;; esac; \
    name="node-v${NODE_VERSION}-linux-${arch}"; \
    cd /tmp; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.xz"; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    grep " ${name}.tar.xz\$" SHASUMS256.txt | sha256sum -c -; \
    tar -xJf "${name}.tar.xz" -C /usr/local --strip-components=1; \
    rm -f "${name}.tar.xz" SHASUMS256.txt; \
    node --version

# pnpm, vite-plus and Rust, each held to a checksum: tools.cjs says where from. Whoever builds this image puts it and
# the commit's pnpm-lock.yaml beside this file. A version that is missing stops it.
COPY tools.cjs pnpm-lock.yaml /opt/tools-from/
RUN node /opt/tools-from/tools.cjs /opt/tools-from/pnpm-lock.yaml "${PNPM_VERSION}" "${VP_VERSION}" /opt/tools rust
ENV PATH=/opt/tools/bin:/opt/tools/rust/bin:$PATH
RUN vp --version && pnpm --version && cargo --version && rustc --version
