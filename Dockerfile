# FormFill Bot — one-click deploy image
# Playwright image ships Chromium + system deps + Node.
FROM mcr.microsoft.com/playwright:v1.48.2-jammy

WORKDIR /app

# Install dependencies first (better layer caching)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# App source
COPY . .

# Runtime data (DB, screenshots, pack photos, backups) lives in a volume
RUN mkdir -p data/screenshots data/pack-photos data/backups
VOLUME ["/app/data"]

ENV NODE_ENV=production
ENV ADMIN_PORT=3101
EXPOSE 3101

# Bot auto-restarts via compose restart policy; launch retry inside the
# bot covers Telegram hiccups.
CMD ["node", "index.js"]
