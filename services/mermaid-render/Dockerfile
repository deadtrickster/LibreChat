# The mermaid render service: node:24-alpine, chromium, and the mermaid build the LibreChat
# client uses. Small on purpose: the LibreChat api image stays browser-free, and this image holds
# one package (mermaid, its version read from client/package.json - the single declaration) and
# the shared config module the client imports.
#
# Build from the repository root:
#   docker build -f services/mermaid-render/Dockerfile -t librechat-mermaid-render .
# Run with a bearer token and publish the port:
#   docker run --rm -p 127.0.0.1:3088:3088 -e MERMAID_RENDER_TOKEN=... librechat-mermaid-render

FROM node:24-alpine

RUN apk add --no-cache \
      chromium \
      nss \
      ca-certificates \
      freetype \
      harfbuzz \
      ttf-dejavu \
      font-noto

ENV CHROMIUM=/usr/bin/chromium-browser \
    PORT=3088 \
    MERMAID_RENDER_TIMEOUT_MS=20000 \
    NODE_ENV=production

WORKDIR /app

# The mermaid version comes from client/package.json, the one place the workspace declares it.
COPY client/package.json /src/client/package.json
RUN MERMAID_VERSION="$(node -p "require('/src/client/package.json').dependencies.mermaid")" \
 && test -n "$MERMAID_VERSION" \
 && printf '{"name":"mermaid-render","private":true,"type":"module"}\n' > package.json \
 && npm install --omit=dev --no-audit --no-fund "mermaid@${MERMAID_VERSION}" \
 && npm cache clean --force \
 && rm -rf /src

# The shared config module is imported by relative path from services/mermaid-render/*.mjs; keep
# the same layout inside the image as in the repository.
COPY client/src/utils/mermaidConfig.ts /app/client/src/utils/mermaidConfig.ts
COPY services/mermaid-render/ /app/services/mermaid-render/

USER node

EXPOSE 3088

CMD ["node", "services/mermaid-render/server.mjs"]
