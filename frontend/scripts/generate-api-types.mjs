// 백엔드 OpenAPI 명세(코드에서 자동 생성, S15P31D110-34)로 FE API 타입 src/shared/types/api-schema.ts를 만든다.
//   pnpm --filter frontend api:types         다시 만든다 (백엔드 API가 바뀌면 실행하고 커밋)
//   pnpm --filter frontend api:types:check   커밋된 파일이 지금 명세와 같은지만 본다 (다르면 실패, 파일은 안 바꿈)
// 도구는 설치하지 않고 버전을 고정해 pnpm dlx로 쓴다. openapi-typescript를 설치하면 워크스페이스 lockfile에서
// 백엔드 의존성(supports-color peer)까지 바뀌기 때문이다.
import { execSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const OPENAPI_TYPESCRIPT = 'openapi-typescript@7.13.0';
const PRETTIER = 'prettier@3.6.2';
const FRONTEND = fileURLToPath(new URL('..', import.meta.url));
// frontend 폴더 기준 상대 경로 (사용자 폴더에 공백이 있어도 명령이 깨지지 않게)
const CACHE = 'node_modules/.cache/api-types';
const SPEC = `${CACHE}/openapi.json`;
const GENERATED = `${CACHE}/api-schema.ts`;
const OUTPUT = 'src/shared/types/api-schema.ts';
const checkOnly = process.argv.includes('--check');

const pnpm = (args) =>
  execSync(`pnpm ${args}`, { cwd: FRONTEND, stdio: 'inherit' });
const read = (path) =>
  readFileSync(join(FRONTEND, path), 'utf8').replaceAll('\r\n', '\n'); // Windows autocrlf 차이는 무시

rmSync(join(FRONTEND, CACHE), { recursive: true, force: true });
mkdirSync(join(FRONTEND, CACHE), { recursive: true });
try {
  // 서버·DB 없이 명세만 만든다 (backend/src/openapi-export.ts, 경로는 backend 폴더 기준)
  pnpm(`--filter backend openapi:export ../frontend/${SPEC}`);
  pnpm(`dlx ${OPENAPI_TYPESCRIPT} ${SPEC} --output ${GENERATED}`);
  // 캐시 파일은 node_modules·.gitignore 안이라 prettier가 기본으로 건너뛴다 → 둘 다 풀고 저장소 .prettierrc 형식으로
  pnpm(
    `dlx ${PRETTIER} --write --with-node-modules --ignore-path .prettierignore ${GENERATED}`,
  );

  if (checkOnly) {
    const current = existsSync(join(FRONTEND, OUTPUT)) ? read(OUTPUT) : '';
    if (read(GENERATED) === current) {
      console.log(`${OUTPUT}이 백엔드 명세와 같습니다.`);
    } else {
      console.error(
        `${OUTPUT}이 백엔드 명세와 다릅니다. pnpm --filter frontend api:types로 다시 만들고 커밋하세요.`,
      );
      process.exitCode = 1;
    }
  } else {
    // 생성·정리가 모두 끝났을 때만 바꾼다 (중간에 실패하면 커밋된 파일은 그대로)
    copyFileSync(join(FRONTEND, GENERATED), join(FRONTEND, OUTPUT));
    console.log(`${OUTPUT}을 다시 만들었습니다.`);
  }
} finally {
  rmSync(join(FRONTEND, CACHE), { recursive: true, force: true });
}
