# Build the static app.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

# Serve the app shell with Caddy and proxy data, log and Withings routes.
# Runs non-root as uid/gid 1000 on internal port 8080.
FROM caddy:2.11-alpine
RUN addgroup -g 1000 app && adduser -D -u 1000 -G app app \
  && mkdir -p /config /data && chown -R 1000:1000 /config /data
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv/app
ENV CADDY_PORT=8080
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -q -O /dev/null "http://127.0.0.1:${CADDY_PORT:-8080}/healthz" || exit 1
