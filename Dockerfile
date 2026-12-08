# One image: builds the React app and the API, and the API serves both on port 4000.
FROM node:22-alpine AS web
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-alpine AS api
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci
COPY server/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
ENV NODE_ENV=production PORT=4000 WEB_DIR=/app/web STORAGE_DIR=/data/storage
WORKDIR /app/server
COPY --from=api /app/server/node_modules ./node_modules
COPY --from=api /app/server/dist ./dist
COPY --from=api /app/server/migrations ./migrations
COPY --from=api /app/server/package.json ./
COPY --from=web /app/web/dist /app/web
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
EXPOSE 4000
VOLUME ["/data/storage"]
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://localhost:4000/api/health || exit 1
CMD ["node", "dist/index.js"]
