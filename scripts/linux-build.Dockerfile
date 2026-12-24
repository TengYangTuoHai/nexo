# Pinned by manifest-list digest so a build never resolves a moving tag:
# `package-linux-container.sh` only pulls this when it is not already on the
# runner, and builds with --pull=false. Bump the digest (and let one build
# pull it) when the base needs refreshing.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl file git libgtk-4-dev pkg-config python3 \
    libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libwebkitgtk-6.0-dev \
    xvfb xauth && rm -rf /var/lib/apt/lists/*
ENV HOME=/root
ENV PATH=/root/.cargo/bin:/root/.local/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs -o /tmp/rustup.sh \
    && sh /tmp/rustup.sh -y --profile minimal --default-toolchain stable \
    && rm /tmp/rustup.sh
ARG NSH_VERSION=v0.11.0
RUN curl -fsSL https://nsh.dev/install.sh -o /tmp/nsh-install.sh \
    && NSH_VERSION="${NSH_VERSION}" sh /tmp/nsh-install.sh \
    && rm /tmp/nsh-install.sh
WORKDIR /work
