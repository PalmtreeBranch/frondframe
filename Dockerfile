# Headless FrondFrame image for CI and reproducible store screenshot rendering.
# Build:  docker build -t frondframe .
# Render: docker run --rm -v "$PWD:/work" -w /work frondframe render my-set --strict
FROM node:22-bookworm-slim AS base

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    HOME=/home/node

WORKDIR /app

COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm ci \
    && node dist/cli.js install-browser --with-deps \
    && npm prune --omit=dev \
    && chown -R node:node /ms-playwright /app \
    && npm cache clean --force \
    && rm -rf /tmp/*

ENV NODE_ENV=production

USER node
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["--help"]
