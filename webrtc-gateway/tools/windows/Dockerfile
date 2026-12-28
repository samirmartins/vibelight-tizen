FROM ubuntu@sha256:68ee22004a9109b44973313b02ff7b1de250f1de0f5ecb628d73f579aaff33ac
COPY toolchain.lock /tmp/toolchain.lock
RUN apt-get update && DEBIAN_FRONTEND=noninteractive xargs -a /tmp/toolchain.lock apt-get install -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* /tmp/toolchain.lock
WORKDIR /workspace
