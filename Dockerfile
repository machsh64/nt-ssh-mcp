FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY src ./src
COPY scripts ./scripts

ENV PORT=32604 \
    HOST=0.0.0.0 \
    MCP_TRANSPORT=http

EXPOSE 32604
CMD ["node", "src/index.js", "--http"]
