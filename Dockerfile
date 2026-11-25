# better-sqlite3 compiles from source where no prebuilt binary exists, which needs the full image.
FROM node:24 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:24-slim
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY server ./server
ENV NODE_ENV=production BOTE_DATA_DIR=/data PORT=3000
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=1m --timeout=5s CMD node -e "fetch('http://localhost:3000/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server/main.ts"]
