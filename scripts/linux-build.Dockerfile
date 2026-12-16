FROM ubuntu:24.04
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
RUN curl -fsSL https://nsh.dev/install.sh -o /tmp/nsh-install.sh \
    && NSH_VERSION=v0.10.0 sh /tmp/nsh-install.sh \
    && rm /tmp/nsh-install.sh
WORKDIR /work
