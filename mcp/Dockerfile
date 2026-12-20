# Build a partir do diretório mcp/ como contexto.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.mjs ./
EXPOSE 3001
USER node
CMD ["node", "server.mjs"]
