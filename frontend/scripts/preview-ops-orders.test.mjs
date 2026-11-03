import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPreviewOrders,
  createPreviewServer,
  previewOrderPage,
} from './preview-ops-orders.mjs';

const today = '2026-11-03';
const orders = createPreviewOrders(today);
const page = (query = '') =>
  previewOrderPage(new URLSearchParams(query), orders, today);

test('기본 업무는 2페이지 이상이며 상태·납기·정렬을 따른다', () => {
  const result = page();
  assert.equal(result.items.length, 20);
  assert.ok(result.total > 20);
  assert.ok(
    result.items.every(
      (order) =>
        !['SHIPPED', 'CANCELLED', 'REJECTED'].includes(order.status) &&
        (!order.requestedDueDate || order.requestedDueDate >= today),
    ),
  );
  assert.equal(
    new Set(
      [...result.items, ...page('page=2').items].map((order) => order.orderNo),
    ).size,
    40,
  );
});

test('환불 대기는 지난 납기의 취소·반려 주문을 포함한다', () => {
  const result = page(
    'status=ALL&due=ALL&paymentStatus=REFUND_REQUESTED&size=100',
  );
  assert.ok(result.total > 0);
  assert.ok(result.items.some((order) => order.status === 'CANCELLED'));
  assert.ok(result.items.some((order) => order.status === 'REJECTED'));
  assert.ok(
    result.items.every((order) => order.paymentStatus === 'REFUND_REQUESTED'),
  );
  assert.ok(result.items.some((order) => order.requestedDueDate < today));
});

test('이메일 접두어·번호·기간·납기 필터가 적용되고 빈 결과를 제공한다', () => {
  const all = 'status=ALL&due=ALL&size=100';
  assert.ok(page(`${all}&email=a`).total > page(`${all}&email=ap`).total);
  assert.ok(page(`${all}&email=ap`).total > page(`${all}&email=appr`).total);
  assert.equal(page(`${all}&email=ppl`).total, 0);
  assert.equal(
    page(`${all}&q=${orders[0].summary.orderNo.toLowerCase()}`).total,
    1,
  );
  assert.equal(page(`${all}&q=${orders[0].itemNos[0]}`).total, 1);
  assert.equal(page(`${all}&q=%25_`).total, 0);
  assert.ok(
    page(`${all}&from=${today}&to=${today}`).items.every((order) =>
      order.createdAt.startsWith(today),
    ),
  );
  assert.ok(
    page('status=ALL&due=UNSPECIFIED').items.every(
      (order) => order.requestedDueDate === null,
    ),
  );
});

let server;
let origin;
let token;
before(async () => {
  server = createPreviewServer(today);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('샘플 세션·운영자 정보·목록·상세를 실제 HTTP로 연결한다', async () => {
  const refresh = await fetch(`${origin}/api/v1/auth/refresh`, {
    method: 'POST',
  });
  token = (await refresh.json()).accessToken;
  const headers = { Authorization: `Bearer ${token}` };
  const me = await fetch(`${origin}/api/v1/me`, { headers });
  assert.equal((await me.json()).name, '샘플 데이터 미리보기');
  const list = await fetch(`${origin}/api/v1/orders`, { headers });
  assert.equal(list.headers.get('X-Orinu-Preview'), 'sample-data-only');
  const data = await list.json();
  const detail = await fetch(
    `${origin}/api/v1/orders/${data.items[0].orderNo}`,
    { headers },
  );
  assert.equal((await detail.json()).orderNo, data.items[0].orderNo);
});

test('샘플 서버에서도 인증 없는 조회·업무 변경·없는 주문을 거부한다', async () => {
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal((await fetch(`${origin}/api/v1/orders`)).status, 401);
  assert.equal(
    (await fetch(`${origin}/api/v1/orders/unknown`, { headers })).status,
    404,
  );
  assert.equal(
    (await fetch(`${origin}/api/v1/orders`, { method: 'POST', headers }))
      .status,
    405,
  );
  assert.equal(
    (await fetch(`${origin}/api/v1/orders?page=0`, { headers })).status,
    400,
  );
});
