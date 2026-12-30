# Standalone WebRTC fixture and TV tests (JDK, Gradle and Node).
FROM node:22-bookworm-slim
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends openjdk-17-jdk-headless curl unzip ca-certificates git g++ gcc ffmpeg libssl-dev libcurl4-openssl-dev make \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL https://services.gradle.org/distributions/gradle-8.9-bin.zip -o /tmp/gradle.zip \
    && unzip -q /tmp/gradle.zip -d /opt && mv /opt/gradle-8.9 /opt/gradle && rm /tmp/gradle.zip
ENV PATH="/opt/gradle/bin:${PATH}"
WORKDIR /work
