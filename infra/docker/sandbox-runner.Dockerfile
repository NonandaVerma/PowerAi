FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    git python3 python3-pip python3-pytest ca-certificates \
    && git config --system --add safe.directory /workspace \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 10001 sandbox
USER sandbox
WORKDIR /workspace
