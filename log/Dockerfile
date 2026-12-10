# Log service: the only writer of trainingsdaten.json.
# Node runs the TypeScript sources directly; there are no dependencies.
FROM node:26-alpine
WORKDIR /app
COPY src/lib/records.ts src/lib/types.ts src/lib/
COPY log/server.ts log/main.ts log/
RUN echo '{"type":"module"}' > package.json
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/api/health || exit 1
CMD ["node", "log/main.ts"]
