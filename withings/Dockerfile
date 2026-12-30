# Optional Withings sync service (compose profile "withings").
# Node runs the TypeScript sources directly; there are no dependencies.
FROM node:26-alpine
WORKDIR /app
COPY package.json ./
COPY withings/withings.ts withings/server.ts withings/
# New named volumes take over the owner of these directories.
RUN mkdir /state /out && chown node:node /state /out
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:8080/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "withings/server.ts"]
