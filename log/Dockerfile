# Log service: serves and writes trainingsdaten.json, owns auth.db, API keys, OpenAPI and daily backups.
# Node runs the TypeScript sources directly; there are no dependencies.
FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY src/lib/dates.ts src/lib/model.ts src/lib/records.ts src/lib/types.ts src/lib/
COPY log/db.ts log/auth.ts log/openapi.ts log/server.ts log/main.ts log/reset-password.ts log/
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8080/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "log/main.ts"]
