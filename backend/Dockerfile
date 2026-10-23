FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@11.15.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json ./backend/package.json

FROM base AS production-deps
RUN pnpm --filter backend... install --prod --frozen-lockfile --ignore-scripts

FROM base AS build
RUN HUSKY=0 pnpm --filter backend... install --frozen-lockfile

COPY backend/src/ ./backend/src/
COPY backend/nest-cli.json backend/tsconfig.json backend/tsconfig.build.json ./backend/

RUN pnpm --filter backend build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app/backend
ENV NODE_ENV=production

COPY --from=build /app/backend/dist ./dist
COPY --from=production-deps /app/node_modules /app/node_modules
COPY --from=production-deps /app/backend/node_modules ./node_modules
COPY --from=production-deps /app/backend/package.json ./package.json

USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
