FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci

COPY . .

ENV PORT=4173
EXPOSE 4173

CMD ["npx", "tsx", "webapp/server.ts"]
