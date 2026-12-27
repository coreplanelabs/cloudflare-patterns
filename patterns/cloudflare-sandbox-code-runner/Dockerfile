FROM python:3.13-slim-trixie
COPY --from=docker.io/cloudflare/sandbox:1.0.3 /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim
RUN mkdir /workspace
WORKDIR /workspace
CMD ["sleep", "infinity"]
