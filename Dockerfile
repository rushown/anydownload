# anydownload — one image: React app + Node relay + yt-dlp
# ---------- 1. build the web app ----------
FROM node:22-slim AS web
WORKDIR /web
COPY client/ ./
RUN npm ci --no-audit --no-fund && npm run build

# ---------- 2. runtime ----------
FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && curl -fsSL -o /usr/local/bin/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
 && chmod +x /usr/local/bin/yt-dlp
WORKDIR /app
COPY server/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server/src ./src
COPY --from=web /web/dist ./public
# Run as the unprivileged "node" user; it owns yt-dlp so the self-update below still works.
RUN chown node:node /usr/local/bin/yt-dlp
USER node
ENV NODE_ENV=production STATIC_DIR=/app/public PORT=10000
EXPOSE 10000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1
# Update yt-dlp on every start (sites change often), then run.
CMD ["sh", "-c", "yt-dlp -U >/dev/null 2>&1 || true; exec node src/index.js"]
