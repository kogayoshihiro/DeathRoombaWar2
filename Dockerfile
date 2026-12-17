# オンライン対戦サーバー(WebSocket)のコンテナ。Cloud Run など WebSocket を通せる環境で動かす。
# Firebase Hosting は静的ファイルのみを配信するため、このサーバーは別に置く(README「公開」)。
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
ENV NODE_ENV=production
# Cloud Run は PORT を渡す(既定 8080)。ローカルでは 8787
ENV PORT=8080
EXPOSE 8080
CMD ["npx", "tsx", "src/server/main.ts"]
