FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npx tsc -p tsconfig.json && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# negocios/ y data/ se montan como volúmenes (ver docker-compose.yml)
EXPOSE 3000
HEALTHCHECK --interval=60s CMD wget -qO- http://localhost:3000/salud || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
