/**
 * MES 스텁 (S15P31D110-130, docs/api.md 통합 시나리오 9 시연용). 실제 MES가 아니라 MES가 부를 API 순서를 보여 준다.
 *
 *   MES_API_BASE_URL=http://localhost:3000/api/v1 MES_TOKEN=<발급한 svc_ 토큰> \
 *     node -r ts-node/register tools/mes-stub.ts <명령>
 *
 *   queued                                         제작 대기 주문 (되돌아온 주문 포함)
 *   report <주문번호> <PRINTING|COMPLETED|SHIPPED> [--occurred-at <ISO 시각>] [--key <멱등성 키>]
 *   run <주문번호>                                 품목별 출력 파일 확인 → PRINTING → COMPLETED → SHIPPED
 *
 * 토큰·서명 URL은 출력하지 않는다. 0 성공, 1 API가 거절·늦은 보고, 2 사용법·설정 오류
 */
import { randomUUID } from 'node:crypto';

type Env = Partial<Record<'MES_API_BASE_URL' | 'MES_TOKEN', string>>;
type Reply = { status: number; replayed: boolean; body: unknown };
const STATUSES = ['PRINTING', 'COMPLETED', 'SHIPPED'];
const USAGE =
  '사용법: queued | report <주문번호> <PRINTING|COMPLETED|SHIPPED> [--occurred-at <ISO>] [--key <키>] | run <주문번호>';

/** 응답에서 사람이 볼 한 줄: 오류는 코드만, 상태 보고는 적용 여부만 */
function summary({ status, replayed, body }: Reply): string {
  const value = (body ?? {}) as Record<string, unknown>;
  const error = value.error as { code?: unknown } | undefined;
  if (error) return `${status} ${String(error.code)}`;
  const applied = value.applied === true ? '적용' : '기록만';
  const reason =
    typeof value.notAppliedReason === 'string'
      ? ` ${value.notAppliedReason}`
      : '';
  return `${status} ${String(value.fromStatus)} → ${String(value.toStatus)} ${applied}${reason}${replayed ? ' (재전송 응답)' : ''}`;
}

/** MES 규칙(ERD 6.8): 201 또는 200 DUPLICATE만 받아들인 보고. LATE(200)·오류는 아니다 */
function accepted({ status, body }: Reply): boolean {
  const reason = (body as { notAppliedReason?: unknown } | null)
    ?.notAppliedReason;
  return status === 201 || (status === 200 && reason === 'DUPLICATE');
}

type Print = (line: string) => void;

/** 끝의 '/'를 뗀다 (정규식 대신: 입력 길이에 비례) */
function withoutTrailingSlash(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

/** 서비스 토큰으로 API를 부르는 MES 쪽 클라이언트 */
function mesClient(base: string, token: string, print: Print) {
  const call = async (
    method: 'GET' | 'POST',
    path: string,
    body?: object,
    key?: string,
  ): Promise<Reply> => {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return {
      status: response.status,
      replayed: response.headers.get('idempotent-replayed') === 'true',
      body: text ? (JSON.parse(text) as unknown) : null,
    };
  };
  const report = async (
    orderNo: string,
    toStatus: string,
    occurredAt = new Date().toISOString(),
    key: string = randomUUID(),
  ) => {
    const reply = await call(
      'POST',
      `/orders/${encodeURIComponent(orderNo)}/status-events`,
      { toStatus, occurredAt, source: 'MES' },
      key,
    );
    // 같은 키로 다시 보낼 때는 본문(시각 포함)이 같아야 처음 응답을 받는다 → 둘 다 보여 준다
    print(
      `${orderNo} ${toStatus}: ${summary(reply)} [--key ${key} --occurred-at ${occurredAt}]`,
    );
    return reply;
  };
  return { call, report };
}
type Client = ReturnType<typeof mesClient>;

/** queued: 제작 대기 주문 (되돌아온 주문 포함) */
async function listQueued({ call }: Client, print: Print): Promise<number> {
  const reply = await call('GET', '/orders?status=QUEUED&size=100');
  if (reply.status !== 200) {
    print(`제작 대기 조회: ${summary(reply)}`);
    return 1;
  }
  const { items } = reply.body as {
    items: { orderNo: string; remakeCount: number; itemsCount: number }[];
  };
  print(`제작 대기 ${items.length}건`);
  for (const item of items)
    print(
      `${item.orderNo} 품목 ${item.itemsCount}개 재제작 ${item.remakeCount}회`,
    );
  return 0;
}

/** report: 상태 하나. 선택 옵션은 --occurred-at·--key만 */
async function reportOne(
  { report }: Client,
  print: Print,
  orderNo: string,
  toStatus: string,
  flags: string[],
): Promise<number> {
  const options: Record<string, string> = {};
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i];
    const value = flags[i + 1];
    if ((flag !== '--occurred-at' && flag !== '--key') || !value) {
      print(USAGE);
      return 2;
    }
    options[flag] = value;
  }
  const reply = await report(
    orderNo,
    toStatus,
    options['--occurred-at'],
    options['--key'],
  );
  return accepted(reply) ? 0 : 1;
}

/** run: 품목별 출력 파일 확인 → PRINTING → COMPLETED → SHIPPED */
async function runOrder(
  { call, report }: Client,
  print: Print,
  orderNo: string,
): Promise<number> {
  const path = `/orders/${encodeURIComponent(orderNo)}`;
  const detail = await call('GET', path);
  if (detail.status !== 200) {
    print(`${orderNo} 조회: ${summary(detail)}`);
    return 1;
  }
  const { items } = detail.body as { items: { itemNo: string }[] };
  for (const { itemNo } of items) {
    const file = await call(
      'GET',
      `${path}/items/${encodeURIComponent(itemNo)}/production-file`,
    );
    if (file.status !== 200) {
      print(`${itemNo} 출력 파일: ${summary(file)}`);
      return 1;
    }
    const { expiresAt } = file.body as { expiresAt: string };
    print(`${itemNo} 출력 파일 받음 (mm, 서명 URL ${expiresAt}까지)`);
  }
  for (const toStatus of STATUSES) {
    // LATE면 출력하지 않으므로 다음 단계로 가지 않는다
    if (!accepted(await report(orderNo, toStatus))) return 1;
  }
  return 0;
}

export async function mesStub(
  args: string[],
  env: Env = process.env,
  print: Print = console.log,
): Promise<number> {
  const base = withoutTrailingSlash(env.MES_API_BASE_URL ?? '');
  const token = env.MES_TOKEN;
  if (!/^https?:\/\//.test(base) || !token?.startsWith('svc_')) {
    print('MES_API_BASE_URL(…/api/v1)과 MES_TOKEN(svc_…)을 환경변수로 주세요');
    return 2;
  }
  const client = mesClient(base, token, print);
  const [command, orderNo, ...rest] = args.filter((value) => value !== '--');
  if (command === 'queued' && orderNo === undefined)
    return listQueued(client, print);
  if (command === 'report' && orderNo && STATUSES.includes(rest[0] ?? ''))
    return reportOne(client, print, orderNo, rest[0]!, rest.slice(1));
  if (command === 'run' && orderNo && rest.length === 0)
    return runOrder(client, print, orderNo);
  print(USAGE);
  return 2;
}

if (require.main === module)
  void mesStub(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error('MES_STUB_FAILED: API 주소와 연결을 확인하세요');
      process.exitCode = 1;
    },
  );
