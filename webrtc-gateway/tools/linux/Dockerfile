FROM ubuntu:22.04
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y \
    build-essential cmake ninja-build pkg-config \
    libgtk-3-dev libssl-dev libcurl4-openssl-dev libdav1d-dev \
    file fuse3 xvfb \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /work
