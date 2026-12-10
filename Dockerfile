FROM node:22-alpine
ENV NODE_ENV=production PORT=3000 DATA_DIR=/app/data
WORKDIR /app
# No runtime dependencies: Node 22 runs the TypeScript sources directly.
COPY package.json ./
COPY src ./src
COPY public ./public
COPY config ./config
# Settings saved from the UI live here. Mount a persistent volume at /app/data.
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "src/main.ts"]
