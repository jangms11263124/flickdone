# @orinu/log-redaction

백엔드와 AI 시제품이 함께 쓰는 이메일 로그 가림 함수다. 외부 라이브러리가 아닌 비공개 내부 워크스페이스 패키지이며 런타임 의존성이 없다. 150번에서 두 `email-mask.ts` 복사본을 이 구현 하나로 옮겼다. 이메일 주소의 유효성을 판정하는 API가 아니다.

```ts
import { maskEmails } from '@orinu/log-redaction';

maskEmails('연락: a+b@example.com'); // '연락: [EMAIL]'
```

구현은 CommonJS JavaScript이고 `.d.ts`로 TypeScript 타입을 제공한다. AI 시제품의 ESM과 NestJS의 CommonJS가 **별도 빌드 없이 같은 함수**를 사용한다. JS 구현도 TypeScript `checkJs`로 검사한다. 과거 부분 문자열 가림 동작과 선형 스캔 방식을 유지했다.

설치는 저장소 루트에서 `pnpm install`로 한다. 두 앱의 `workspace:*` 의존성이 이 패키지를 연결한다. 운영 설치·컨테이너 빌드도 워크스페이스 루트를 기준으로 하거나 이 패키지를 포함해 배포해야 한다. `backend/`만 따로 복사하고 패키지 없이 실행하면 안 된다. 아직 병합되지 않은 Docker 이미지 구현은 이 작업에서 변경하지 않았다.

```sh
pnpm --filter @orinu/log-redaction typecheck
pnpm --filter @orinu/log-redaction test
pnpm --filter backend test:ai
pnpm --filter ai-intake-mvp test
```

공통 패키지 시험은 CJS/ESM에서 같은 함수 로딩, 이메일 부분 문자열 경계, 별도 프로세스의 100만 문자 입력·10초 제한을 확인한다. 앱별 로그 함수의 전화번호·URL·Bearer·이름/주소 가림은 기존 앱에 남겨 두었으며 함께 회귀 시험한다. 두 앱이 서로의 소스 디렉터리를 직접 import하지 않는다.

Node.js 24, TypeScript 5.9.3, `@types/node` 24.19.2를 사용한다. 새 외부 런타임 의존성은 없으며 lockfile의 기존 FE·BE 외부 패키지 버전은 바꾸지 않았다. [150번 검증·남은 제한](../../docs/ai/150-sonar-cleanup.md).
