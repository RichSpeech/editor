FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=80
COPY package.json package-lock.json ./
COPY server/ server/
COPY web/ web/
EXPOSE 80
CMD ["node", "server/serve.mjs"]
