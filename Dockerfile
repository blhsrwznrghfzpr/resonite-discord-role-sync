FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
COPY test ./test
RUN npm run check && npm test && npm prune --omit=dev --ignore-scripts \
    && chmod -R a+rX src node_modules package.json

FROM node:24-bookworm-slim
WORKDIR /app
RUN mkdir data && chown node:node data
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/src ./src
USER node
CMD ["node", "src/main.ts"]
