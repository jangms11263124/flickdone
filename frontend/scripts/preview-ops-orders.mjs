/**
 * 53 수동 확인용 샘플 API. 실행: node frontend/scripts/preview-ops-orders.mjs
 * 별도 터미널에서 pnpm --filter frontend dev를 실행하고 /ops/orders를 연다.
 * 실제 API·DB·계정을 사용하지 않으며 127.0.0.1:3000에만 바인딩한다.
 * 종료: Ctrl+C. 실제 백엔드를 연결할 때는 이 프로세스를 먼저 종료한다.
 */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ACTIVE = ['RECEIVED', 'REVIEWING', 'QUEUED', 'PRINTING', 'COMPLETED'];
const STATUSES = [...ACTIVE, 'SHIPPED', 'CANCELLED', 'REJECTED'];
const EMAILS = [
  'a@example.invalid',
  'apple@example.invalid',
  'appreciate@example.invalid',
  'b@example.invalid',
];

export function koreanToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function offsetDate(today, days) {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function createPreviewOrders(today) {
  return Array.from({ length: 96 }, (_, index) => {
    const status = STATUSES[index % STATUSES.length];
    const ended = status === 'CANCELLED' || status === 'REJECTED';
    const createdDate = offsetDate(today, -Math.floor(index / 4));
    const orderNo = `ORD-${createdDate.replaceAll('-', '').slice(2)}-${String(index + 1).padStart(4, '0')}`;
    return {
      email: EMAILS[index % EMAILS.length],
      itemNos: [`${orderNo}-01`, `${orderNo}-02`],
      summary: {
        orderNo,
        status,
        paymentStatus: ended
          ? index % 3 === 0
            ? 'REFUNDED'
            : 'REFUND_REQUESTED'
          : status === 'RECEIVED'
            ? 'UNPAID'
            : 'PAID',
        chargeAmount: 29700 + index * 3300,
        currency: 'KRW',
        itemsCount: (index % 4) + 1,
        requestedDueDate:
          index % 5 === 0
            ? null
            : offsetDate(
                today,
                ended || status === 'SHIPPED' || index % 5 === 1
                  ? -3
                  : index % 6,
              ),
        remakeCount: index % 7 === 0 ? 1 : 0,
        createdAt: `${createdDate}T01:00:00.000Z`,
      },
    };
  });
}

export function previewOrderPage(params, orders, today) {
  const page = Number(params.get('page') ?? 1);
  const size = Number(params.get('size') ?? 20);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 100
  )
    throw new Error('잘못된 페이지 조건');
  const status = params.get('status');
  const payment = params.get('paymentStatus');
  const due = params.get('due') ?? 'UPCOMING';
  const q = (params.get('q') ?? '').trim().toLowerCase();
  const email = (params.get('email') ?? '').trim().toLowerCase();
  const from = params.get('from');
  const to = params.get('to');
  const matches = orders
    .filter(({ summary: order, email: customerEmail, itemNos }) => {
      if (
        status
          ? status !== 'ALL' && order.status !== status
          : !ACTIVE.includes(order.status)
      )
        return false;
      if (payment && order.paymentStatus !== payment) return false;
      if (email && !customerEmail.startsWith(email)) return false;
      if (
        q &&
        ![order.orderNo, ...itemNos].some((value) =>
          value.toLowerCase().includes(q),
        )
      )
        return false;
      const createdDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(order.createdAt));
      if ((from && createdDate < from) || (to && createdDate > to))
        return false;
      const date = order.requestedDueDate;
      if (due === 'UPCOMING' && date !== null && date < today) return false;
      if (due === 'OVERDUE' && (date === null || date >= today)) return false;
      return due !== 'UNSPECIFIED' || date === null;
    })
    .map(({ summary }) => summary)
    .sort((left, right) => {
      if (left.requestedDueDate !== right.requestedDueDate) {
        if (left.requestedDueDate === null) return 1;
        if (right.requestedDueDate === null) return -1;
        return left.requestedDueDate.localeCompare(right.requestedDueDate);
      }
      return (
        left.createdAt.localeCompare(right.createdAt) ||
        left.orderNo.localeCompare(right.orderNo)
      );
    });
  return {
    items: matches.slice((page - 1) * size, page * size),
    page,
    size,
    total: matches.length,
  };
}

export function createPreviewServer(today = koreanToday()) {
  const orders = createPreviewOrders(today);
  const accessToken = randomUUID(); // 이 로컬 샘플 서버에서만 사용하는 세션 표식
  return createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1:3000');
    const send = (status, body) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Orinu-Preview': 'sample-data-only',
      });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    const error = (status, code) =>
      send(status, { error: { code, message: code, details: {} } });
    if (request.method === 'POST' && url.pathname === '/api/v1/auth/refresh')
      return send(200, { accessToken });
    if (request.method === 'POST' && url.pathname === '/api/v1/auth/logout')
      return send(204);
    if (request.method !== 'GET') return error(405, 'PREVIEW_READ_ONLY');
    if (request.headers.authorization !== `Bearer ${accessToken}`)
      return error(401, 'LOGIN_REQUIRED');
    if (url.pathname === '/api/v1/me')
      return send(200, {
        publicId: 'local-preview-operator',
        email: 'preview@example.invalid',
        role: 'OPERATOR',
        name: '샘플 데이터 미리보기',
        phone: null,
      });
    if (url.pathname === '/api/v1/orders') {
      try {
        return send(200, previewOrderPage(url.searchParams, orders, today));
      } catch {
        return error(400, 'VALIDATION_FAILED');
      }
    }
    const match = /^\/api\/v1\/orders\/([^/]+)$/.exec(url.pathname);
    if (match) {
      const order = orders.find(({ summary }) => summary.orderNo === match[1]);
      // 53에서 표시하는 상세 요약 필드만 제공한다. 상태 변경·결제·품목 상세는 제공하지 않는다.
      return order ? send(200, order.summary) : error(404, 'NOT_FOUND');
    }
    return error(404, 'NOT_FOUND');
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  if (process.env.NODE_ENV === 'production')
    throw new Error('샘플 API는 운영 환경에서 실행할 수 없습니다.');
  const server = createPreviewServer();
  server.on('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(3000, '127.0.0.1', () =>
    console.log(
      '샘플 주문 API 실행 중: 127.0.0.1:3000 — 실제 주문·계정 데이터 없음. 화면: http://127.0.0.1:3001/ops/orders',
    ),
  );
}
