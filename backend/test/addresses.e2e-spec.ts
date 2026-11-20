import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import {
  ADDRESS_LIMIT,
  addressListResponseSchema,
  addressResponseSchema,
  type AddressResponse,
} from '../src/addresses/addresses.schema';
import type { ErrorBody } from '../src/common/api-error';
import * as s from '../src/db/schema';
import {
  createOrderAuthHarness,
  registerAndLogin,
  type OrderAuthHarness,
  type OrderLogin,
} from './support/order-auth.fixture';

/** 회원 배송지 목록 동작표 (docs/api.md 2장 배송지, docs/erd.md 5.14) */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;

describeIfDb('회원 배송지 (e2e)', () => {
  let harness: OrderAuthHarness;

  beforeAll(async () => {
    harness = await createOrderAuthHarness();
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
    await harness.db.execute(sql`DELETE FROM login_attempts`);
  });

  const server = () => harness.app.getHttpServer();
  const code = (res: request.Response) => (res.body as ErrorBody).error.code;
  const home = {
    label: '집',
    recipientName: '홍길동',
    phone: '010-1234-5678',
    postalCode: '06236',
    address1: '서울 강남구 테헤란로 212',
    address2: '12층',
    note: '문 앞에 놓아주세요',
  };
  const list = (login: OrderLogin) =>
    request(server())
      .get('/api/v1/me/addresses')
      .set('Authorization', login.authorization);
  const create = (login: OrderLogin, body: object = home) =>
    request(server())
      .post('/api/v1/me/addresses')
      .set('Authorization', login.authorization)
      .send(body);
  const update = (login: OrderLogin, addressId: string, body: object) =>
    request(server())
      .patch(`/api/v1/me/addresses/${addressId}`)
      .set('Authorization', login.authorization)
      .send(body);
  const remove = (login: OrderLogin, addressId: string) =>
    request(server())
      .delete(`/api/v1/me/addresses/${addressId}`)
      .set('Authorization', login.authorization);
  const created = async (login: OrderLogin, body: object = home) =>
    addressResponseSchema.parse((await create(login, body).expect(201)).body);
  const listed = async (login: OrderLogin) =>
    addressListResponseSchema.parse((await list(login).expect(200)).body);
  const defaults = (items: AddressResponse[]) =>
    items.filter((item) => item.isDefault).map((item) => item.addressId);

  it('추가한 배송지를 목록에서 돌려준다. 연락처는 숫자만, 빈 이름·배송 요청은 null', async () => {
    const login = await registerAndLogin(harness);
    expect(await listed(login)).toEqual({ items: [], limit: ADDRESS_LIMIT });

    const first = await created(login);
    expect(first).toEqual({
      ...home,
      addressId: first.addressId,
      phone: '01012345678',
      isDefault: true, // 첫 배송지는 기본 배송지
    });
    const second = await created(login, {
      ...home,
      label: '',
      recipientName: '  김회사  ',
      note: '',
    });
    expect(second).toMatchObject({
      label: null,
      recipientName: '김회사',
      note: null,
      isDefault: false,
    });
    // 기본 배송지가 맨 앞, 그다음은 최근에 추가한 순
    const third = await created(login, { ...home, label: '회사' });
    expect((await listed(login)).items.map((item) => item.addressId)).toEqual([
      first.addressId,
      third.addressId,
      second.addressId,
    ]);
  });

  it('형식이 틀린 본문은 400이고 칸을 알려준다', async () => {
    const login = await registerAndLogin(harness);
    const res = await create(login, {
      ...home,
      phone: '1234',
      postalCode: '0623',
      address2: ' ',
      label: 'x'.repeat(31),
      unknown: true,
    }).expect(400);
    expect(code(res)).toBe('VALIDATION_FAILED');
    const fields = (
      res.body as { error: { details: { fields: { path: string }[] } } }
    ).error.details.fields.map((field) => field.path);
    expect(fields).toEqual(
      expect.arrayContaining(['phone', 'postalCode', 'address2', 'label']),
    );
    expect((await listed(login)).items).toEqual([]);
  });

  it('기본 배송지는 늘 하나다: 지정하면 옮겨 가고, 지우면 최근 배송지가 이어받는다', async () => {
    const login = await registerAndLogin(harness);
    const first = await created(login);
    const second = await created(login, { ...home, label: '회사' });
    const third = await created(login, {
      ...home,
      label: '본가',
      isDefault: true,
    });
    expect(defaults((await listed(login)).items)).toEqual([third.addressId]);

    const moved = addressResponseSchema.parse(
      (await update(login, first.addressId, { isDefault: true }).expect(200))
        .body,
    );
    expect(moved.isDefault).toBe(true);
    expect(defaults((await listed(login)).items)).toEqual([first.addressId]);
    // 기본 해제는 다른 배송지를 지정해서만 한다
    expect(
      code(await update(login, first.addressId, { isDefault: false })),
    ).toBe('VALIDATION_FAILED');

    await remove(login, first.addressId).expect(204);
    expect(defaults((await listed(login)).items)).toEqual([third.addressId]);
    await remove(login, second.addressId).expect(204);
    await remove(login, third.addressId).expect(204);
    expect((await listed(login)).items).toEqual([]);
  });

  it('보낸 항목만 바꾸고, 이름·배송 요청은 null·빈 칸으로 지운다', async () => {
    const login = await registerAndLogin(harness);
    const address = await created(login);
    const res = await update(login, address.addressId, {
      recipientName: '김철수',
      phone: '02-123-4567',
      label: null,
      note: '',
    }).expect(200);
    expect(addressResponseSchema.parse(res.body)).toEqual({
      ...address,
      recipientName: '김철수',
      phone: '021234567',
      label: null,
      note: null,
    });
    expect(code(await update(login, address.addressId, {}).expect(400))).toBe(
      'VALIDATION_FAILED',
    );
    expect(
      code(
        await update(login, address.addressId, { address2: '' }).expect(400),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('남의 배송지는 보이지 않고 고치거나 지울 수 없다 (404)', async () => {
    const owner = await registerAndLogin(harness);
    const other = await registerAndLogin(harness);
    const address = await created(owner);

    expect((await listed(other)).items).toEqual([]);
    const patched = await update(other, address.addressId, {
      recipientName: '남',
      isDefault: true,
    }).expect(404);
    expect(code(patched)).toBe('NOT_FOUND');
    await remove(other, address.addressId).expect(404);
    await update(owner, 'adr_none000000', { recipientName: '남' }).expect(404);
    expect((await listed(owner)).items).toEqual([address]);
  });

  it(`${ADDRESS_LIMIT}개를 넘겨 저장할 수 없다 (409), 지우면 다시 추가할 수 있다`, async () => {
    const login = await registerAndLogin(harness);
    for (let i = 0; i < ADDRESS_LIMIT; i += 1)
      await created(login, { ...home, label: `배송지 ${i + 1}` });
    const res = await create(login).expect(409);
    expect(code(res)).toBe('ADDRESS_LIMIT_REACHED');
    expect((res.body as ErrorBody).error.details).toEqual({
      limit: ADDRESS_LIMIT,
    });
    const { items } = await listed(login);
    expect(items).toHaveLength(ADDRESS_LIMIT);
    await remove(login, items[1]!.addressId).expect(204);
    await create(login).expect(201);
  });

  it('동시에 추가해도 상한과 기본 배송지 하나를 지킨다', async () => {
    const login = await registerAndLogin(harness);
    const results = await Promise.all(
      Array.from({ length: ADDRESS_LIMIT + 3 }, (_, i) =>
        create(login, { ...home, label: `동시 ${i}`, isDefault: true }),
      ),
    );
    expect(results.map((res) => res.status).sort()).toEqual([
      ...Array.from({ length: ADDRESS_LIMIT }, () => 201),
      409,
      409,
      409,
    ]);
    const { items } = await listed(login);
    expect(items).toHaveLength(ADDRESS_LIMIT);
    expect(defaults(items)).toHaveLength(1);
  });

  it('로그인하지 않았거나 고객이 아니면 쓸 수 없다', async () => {
    await request(server()).get('/api/v1/me/addresses').expect(401);
    const operator = await registerAndLogin(harness, 'OPERATOR');
    await list(operator).expect(403);
    await create(operator).expect(403);
  });

  it('탈퇴하면 저장한 배송지를 모두 지운다', async () => {
    const login = await registerAndLogin(harness);
    const other = await registerAndLogin(harness);
    await created(login);
    await created(login, { ...home, label: '회사' });
    const kept = await created(other);

    await request(server())
      .delete('/api/v1/me')
      .set('Authorization', login.authorization)
      .send({ password: login.password })
      .expect(204);
    expect(
      await harness.db
        .select()
        .from(s.userAddresses)
        .where(eq(s.userAddresses.userId, login.user.id)),
    ).toEqual([]);
    // 탈퇴한 토큰으로는 다시 저장할 수 없다
    await create(login).expect(401);
    expect((await listed(other)).items).toEqual([kept]);
  });
});
