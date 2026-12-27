FROM node:22-bookworm AS compile
WORKDIR /code
RUN npm install -g pnpm@10.11.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
ENV npm_config_nodedir=/usr/local CI=true
RUN --mount=type=cache,target=/store pnpm install --store-dir=/store --frozen-lockfile
COPY . .
RUN --mount=type=cache,target=/store pnpm build && npm_config_store_dir=/store pnpm prune --prod --ignore-scripts

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 DATABASE_PATH=/app/data/rules.db
RUN mkdir data && chown node:node data
COPY --from=compile /code/dist dist
COPY --from=compile /code/node_modules node_modules
COPY package.json ./
USER node
EXPOSE 5173
HEALTHCHECK --interval=30s --timeout=4s CMD node -e "fetch('http://127.0.0.1:5173/health').then(r=>process.exit(r.ok?0:1))"
CMD ["node","dist/server/node.js"]
