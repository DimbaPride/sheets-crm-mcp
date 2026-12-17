# ---- build stage ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# ---- runtime stage ----
FROM node:22-alpine
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_FILE=/data/contacts.json \
    SEED_FILE=/app/data/seed-contacts.json \
    AUDIT_LOG_PATH=/data/audit.jsonl
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY data/seed-contacts.json ./data/seed-contacts.json
# Non-root user; /data is the only writable location.
RUN mkdir /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
# Shell form so $PORT (Render injects its own) is expanded at run time.
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
# Auth must be supplied at run time: MCP_AUTH_TOKEN and/or PUBLIC_URL + OAUTH_OWNER_PASSPHRASE + OAUTH_SIGNING_SECRET. For stdio use: docker run -i ... node dist/main-stdio.js
CMD ["node", "dist/main-http.js"]
