FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/expense.db \
    NODE_NO_WARNINGS=1
COPY package.json server.js ./
COPY public ./public
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
