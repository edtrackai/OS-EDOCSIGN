FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
RUN pnpm build && pnpm prune --prod && chmod -R go+rX package.json pnpm-lock.yaml node_modules dist

FROM node:22-bookworm-slim
ENV NODE_ENV=production
ENV LISTEN_HOST=0.0.0.0
WORKDIR /app
COPY --from=build /app/package.json /app/pnpm-lock.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Whoever has the same number on the server can read the keys out of the memory of the service. The user "node" has 1000, which is the
# first person on most servers. Nobody gets this one: it is above the numbers for people and system users, below the ones that systemd
# gives to its services (61184), and small enough for Docker without root. The same number is in the Compose files and in the server script.
USER 61071:61071
EXPOSE 3000
ENTRYPOINT ["node", "dist/index.js"]
CMD ["serve"]
