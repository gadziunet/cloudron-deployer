FROM node:22-slim
# sqlite3: Cloudron robi nim kopie zapasowa bazy (dodatek localstorage z sqlite uruchamia ten obraz z poleceniem sqlite3)
RUN apt-get update && apt-get install -y --no-install-recommends sqlite3 \
  && rm -rf /var/lib/apt/lists/*
# Cloudron CLI: to nim wdrazamy aplikacje na serwery Cloudron
RUN npm install -g cloudron@9 && npm cache clean --force
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY start.sh ./start.sh
# Wersja z tagu wydania (GitHub Actions), pokazywana w nagłówku aplikacji
ARG APP_VERSION=
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 APP_VERSION=$APP_VERSION
VOLUME /data
EXPOSE 3000
# Start jako root: start.sh ustawia wlasciciela katalogu danych i przechodzi na uzytkownika "node"
CMD ["/app/start.sh"]
