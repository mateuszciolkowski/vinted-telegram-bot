FROM node:22-alpine
WORKDIR /app
COPY package.json bot.js panel.js panel.html vinted-api.js ./
RUN mkdir /data && chown node:node /data
ENV DATA_FILE=/data/data.json PANEL_HOST=0.0.0.0 PANEL_PORT=8080
USER node
VOLUME /data
CMD ["node", "bot.js"]
