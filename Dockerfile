# Build the static app.
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

# Serve the app shell with Caddy and proxy data, log and Withings routes.
# Non-root user 1000:1000 is prepared here; Compose sets user and CADDY_PORT=8080
# during rollout, before the image switches its default user and port in a later step.
FROM caddy:2.11-alpine
RUN addgroup -g 1000 app && adduser -D -u 1000 -G app app
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv/app
EXPOSE 80 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -q -O /dev/null "http://127.0.0.1:${CADDY_PORT:-80}/healthz" || exit 1
