# Production image for any container host (free tiers included).
# Serve mode (default): API + poll loop. Cron mode: RUN_ONCE=1 indexes to
# head once and exits. See docs/DEPLOY-FREE.md.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 8787
# Serve-mode liveness only; a RUN_ONCE job exits before this matters.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8787}/health" || exit 1
CMD ["node", "dist/main.js"]
