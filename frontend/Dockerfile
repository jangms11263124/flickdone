FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@11.15.1
ARG PNPM_CACHE_SCOPE=local

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY frontend/package.json ./frontend/package.json

RUN --mount=type=cache,id=d110-pnpm-${PNPM_CACHE_SCOPE},target=/pnpm/store \
    HUSKY=0 pnpm --filter frontend... install --store-dir /pnpm/store --frozen-lockfile

COPY frontend/src/ ./frontend/src/
COPY frontend/public/ ./frontend/public/
COPY frontend/next.config.ts frontend/tsconfig.json ./frontend/

RUN pnpm --filter frontend build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app/frontend
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

COPY --from=build --chown=root:root /app/frontend/.next/standalone /app/
COPY --from=build --chown=root:root /app/frontend/.next/static ./.next/static
COPY --from=build --chown=root:root /app/frontend/public ./public

# 실행 코드와 정적 파일은 보호하고, Next.js 16.4.2의 캐시 경로만 쓰기를 허용한다.
RUN chmod -R u=rwX,go=rX /app \
    && mkdir -p .next/cache .next/server/route-cache \
    && chown -R node:node .next/cache .next/server/route-cache

USER node
EXPOSE 3000
CMD ["node", "server.js"]
