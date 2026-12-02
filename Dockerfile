FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY sql ./sql
COPY public ./public
COPY test ./test
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
