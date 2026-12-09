FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY server/ server/
COPY web/ web/
USER node
EXPOSE 3000
CMD ["node", "server/serve.mjs", "--host", "0.0.0.0", "--port", "3000"]
