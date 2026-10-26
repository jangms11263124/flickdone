FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@11.15.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY frontend/package.json ./frontend/package.json

RUN HUSKY=0 pnpm --filter frontend... install --frozen-lockfile

COPY frontend/src/ ./frontend/src/
COPY frontend/next.config.ts frontend/tsconfig.json ./frontend/

RUN pnpm --filter frontend build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app/frontend
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

COPY --from=build --chown=node:node /app/frontend/.next/standalone /app/
COPY --from=build --chown=node:node /app/frontend/.next/static ./.next/static

USER node
EXPOSE 3000
CMD ["node", "server.js"]
