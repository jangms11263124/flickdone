FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN npm install --global pnpm@11.15.1
ARG PNPM_CACHE_SCOPE=local

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json ./backend/package.json
# workspace 의존성을 설치하기 전에 공통 패키지의 선언을 제공한다.
COPY packages/log-redaction/package.json ./packages/log-redaction/package.json

FROM base AS production-deps
RUN --mount=type=cache,id=d110-pnpm-${PNPM_CACHE_SCOPE},target=/pnpm/store \
    pnpm --filter backend... install --store-dir /pnpm/store --prod --frozen-lockfile --ignore-scripts

FROM base AS build
RUN --mount=type=cache,id=d110-pnpm-${PNPM_CACHE_SCOPE},target=/pnpm/store \
    HUSKY=0 pnpm --filter backend... install --store-dir /pnpm/store --frozen-lockfile

# BE 컴파일에 필요한 타입 선언과 마스킹 코드를 복사한다.
# Dockerfile.dockerignore에서 허용한 파일만 복사된다.
COPY packages/log-redaction/ ./packages/log-redaction/
COPY backend/src/ ./backend/src/
COPY backend/nest-cli.json backend/tsconfig.json backend/tsconfig.build.json ./backend/

RUN pnpm --filter backend build

FROM build AS migration
WORKDIR /app/backend

COPY backend/drizzle.config.ts ./
COPY backend/drizzle/ ./drizzle/
COPY backend/tools/migration-plan.cjs ./tools/migration-plan.cjs

USER node
CMD ["pnpm", "--filter", "backend", "db:migrate"]

FROM node:24-bookworm-slim AS runtime
WORKDIR /app/backend
ENV NODE_ENV=production
# 사양서(PDF) 쪽 이미지 변환(F1-04). pdfinfo·pdftoppm을 별도 프로세스로 실행한다
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils \
    && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/backend/dist ./dist
# pnpm 링크가 가리키는 경로에 패키지를 배치한다. 개발 도구와 테스트는 제외한다.
COPY --from=build /app/packages/log-redaction/package.json \
    /app/packages/log-redaction/email-mask.js \
    /app/packages/log-redaction/email-mask.d.ts \
    /app/packages/log-redaction/
COPY --from=production-deps /app/node_modules /app/node_modules
COPY --from=production-deps /app/backend/node_modules ./node_modules
COPY --from=production-deps /app/backend/package.json ./package.json

USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
