import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { errorResponseSchema } from '../src/common/openapi';
import * as s from '../src/db/schema';
import { productionFileResponseSchema } from '../src/orders/order-query.schema';
import {
  ObjectStorage,
  StorageUnavailableError,
} from '../src/storage/object-storage';
import { FakeObjectStorage } from './support/fake-object-storage';
import {
  authenticatedOrder,
  createOrderAuthHarness,
  createServiceClient,
  registerAndLogin,
  transition,
  type OrderAuthHarness,
} from './support/order-auth.fixture';

/**
 * docs/api.md 7장 출력용 파일 (-129 동작표). 저장소는 메모리 가짜로 바꿔 서명한 키·이름을 본다.
 * 상태별 동작은 읽기만 하므로 주문 상태를 DB에서 바로 바꾼다
 */
const describeIfDb = process.env.DATABASE_URL ? describe : describe.skip;
type OrderStatus = (typeof s.orderStatus.enumValues)[number];

function expectError(response: request.Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const { error } = errorResponseSchema.parse(response.body);
  expect(error.code).toBe(code);
  return error;
}

describeIfDb('출력용 파일 API (e2e)', () => {
  const storage = new FakeObjectStorage();
  let harness: OrderAuthHarness;

  beforeAll(async () => {
    harness = await createOrderAuthHarness((builder) =>
      builder.overrideProvider(ObjectStorage).useValue(storage),
    );
  }, 60_000);
  afterAll(() => harness?.close());
  beforeEach(async () => {
    storage.reset();
    // 테스트마다 가입·로그인을 하므로 앞 테스트의 호출 수가 가입 제한에 걸리지 않게
    await harness.db.execute(sql`DELETE FROM rate_limit_counters`);
  });

  function get(orderNo: string, itemNo: string, authorization?: string) {
    const pending = request(harness.app.getHttpServer()).get(
      `/api/v1/orders/${orderNo}/items/${itemNo}/production-file`,
    );
    return authorization === undefined
      ? pending
      : pending.set('Authorization', authorization);
  }

  /** 운영자가 실제 API로 제작 대기(QUEUED)까지 넘긴 주문. 품목 2개: STL·OBJ, 둘 다 MM 원본 */
  async function queuedOrder() {
    const order = await authenticatedOrder(harness, 'QUEUED');
    await transition(
      harness,
      order,
      order.staff.authorization,
      randomUUID(),
    ).expect(201);
    const items = await harness.db
      .select({
        id: s.orderItems.id,
        itemNo: s.orderItems.itemNo,
        fileId: s.orderItems.fileId,
      })
      .from(s.orderItems)
      .where(eq(s.orderItems.orderId, order.orderId))
      .orderBy(asc(s.orderItems.itemNo));
    const [stl, obj] = items;
    if (!stl || !obj) throw new Error('출력용 파일 테스트 품목 없음');
    return { ...order, stl, obj };
  }

  async function setStatus(orderId: string, status: OrderStatus) {
    await harness.db
      .update(s.orders)
      .set({ status })
      .where(eq(s.orders.id, orderId));
  }

  /** 품목에 출력 파일을 정하는 분석 결과를 붙인다 */
  async function attachAnalysis(
    itemId: string,
    outputStorageKey: string | null,
  ) {
    const [mesh] = await harness.db
      .insert(s.meshAnalyses)
      .values({
        id: randomUUID(),
        analysisKey: randomUUID(),
        analyzerVersion: 'test',
        settingsHash: 'test',
        unit: outputStorageKey ? 'INCH' : 'MM',
        measuredTarget: 'ORIGINAL',
        repairStatus: 'NOT_NEEDED',
        outputStorageKey,
      })
      .returning({ id: s.meshAnalyses.id });
    if (!mesh) throw new Error('분석 결과 준비 실패');
    await harness.db
      .update(s.orderItems)
      .set({ outputMeshAnalysisId: mesh.id })
      .where(eq(s.orderItems.id, itemId));
  }

  async function fileOf(fileId: string) {
    const [file] = await harness.db
      .select()
      .from(s.uploadedFiles)
      .where(eq(s.uploadedFiles.id, fileId));
    if (!file) throw new Error('출력용 파일 테스트 파일 없음');
    return file;
  }

  describe('권한', () => {
    it('로그인 없음·모르는 MES 토큰은 401', async () => {
      const order = await queuedOrder();
      expectError(
        await get(order.orderNo, order.stl.itemNo),
        401,
        'LOGIN_REQUIRED',
      );
      expectError(
        await get(order.orderNo, order.stl.itemNo, 'Bearer svc_unknown'),
        401,
        'UNAUTHORIZED',
      );
      expect(storage.calls).toEqual([]);
    });

    it('고객은 자기 주문이어도 403', async () => {
      const order = await queuedOrder();
      expectError(
        await get(
          order.orderNo,
          order.stl.itemNo,
          order.customer.authorization,
        ),
        403,
        'FORBIDDEN',
      );
      expect(storage.calls).toEqual([]);
    });

    it('PRODUCTION_READ 권한이 없는 MES 토큰은 403', async () => {
      const order = await queuedOrder();
      const writeOnly = await createServiceClient(harness, [
        'PRODUCTION_EVENT_WRITE',
      ]);
      expectError(
        await get(order.orderNo, order.stl.itemNo, writeOnly.authorization),
        403,
        'FORBIDDEN',
      );
    });
  });

  describe('찾기', () => {
    it('없는 주문·그 주문에 없는 품목은 404', async () => {
      const order = await queuedOrder();
      const other = await queuedOrder();
      const staff = order.staff.authorization;
      expectError(
        await get('ORD-000101-9999', order.stl.itemNo, staff),
        404,
        'NOT_FOUND',
      );
      expectError(
        await get(order.orderNo, other.stl.itemNo, staff),
        404,
        'NOT_FOUND',
      );
      expectError(
        await get(order.orderNo, `${order.orderNo}-99`, staff),
        404,
        'NOT_FOUND',
      );
      expect(storage.calls).toEqual([]);
    });

    it('MES는 제작 대기가 된 적 없는 주문을 404로 보고, 운영자는 409로 본다', async () => {
      // 'REVIEWING' 대상 준비는 전이 전이라 주문이 아직 RECEIVED다
      const order = await authenticatedOrder(harness, 'REVIEWING');
      const [item] = await harness.db
        .select({ itemNo: s.orderItems.itemNo })
        .from(s.orderItems)
        .where(eq(s.orderItems.orderId, order.orderId));
      if (!item) throw new Error('품목 없음');
      const mes = await createServiceClient(harness);
      expectError(
        await get(order.orderNo, item.itemNo, mes.authorization),
        404,
        'NOT_FOUND',
      );
      const error = expectError(
        await get(order.orderNo, item.itemNo, order.staff.authorization),
        409,
        'ORDER_NOT_IN_PRODUCTION',
      );
      expect(error.details).toEqual({ orderStatus: 'RECEIVED' });
    });
  });

  describe('주문 상태', () => {
    it.each<OrderStatus>(['QUEUED', 'PRINTING', 'COMPLETED'])(
      '%s면 운영자·관리자·MES 모두 받는다',
      async (status) => {
        const order = await queuedOrder();
        await setStatus(order.orderId, status);
        const admin = await registerAndLogin(harness, 'ADMIN');
        const mes = await createServiceClient(harness);
        for (const authorization of [
          order.staff.authorization,
          admin.authorization,
          mes.authorization,
        ])
          await get(order.orderNo, order.stl.itemNo, authorization).expect(200);
        expect(storage.calls).toHaveLength(3);
      },
    );

    it.each<OrderStatus>([
      'RECEIVED',
      'REVIEWING',
      'SHIPPED',
      'CANCELLED',
      'REJECTED',
    ])('%s면 409 ORDER_NOT_IN_PRODUCTION', async (status) => {
      const order = await queuedOrder();
      await setStatus(order.orderId, status);
      const error = expectError(
        await get(order.orderNo, order.stl.itemNo, order.staff.authorization),
        409,
        'ORDER_NOT_IN_PRODUCTION',
      );
      expect(error.details).toEqual({ orderStatus: status });
      expect(storage.calls).toEqual([]);
    });

    it('MES는 제작 대기 뒤 취소된 주문을 409로 알게 된다', async () => {
      const order = await queuedOrder();
      await request(harness.app.getHttpServer())
        .post(`/api/v1/orders/${order.orderNo}/status-events`)
        .set('Authorization', order.staff.authorization)
        .set('Idempotency-Key', randomUUID())
        .send({ toStatus: 'CANCELLED' })
        .expect(201);
      const mes = await createServiceClient(harness);
      const error = expectError(
        await get(order.orderNo, order.stl.itemNo, mes.authorization),
        409,
        'ORDER_NOT_IN_PRODUCTION',
      );
      expect(error.details).toEqual({ orderStatus: 'CANCELLED' });
    });
  });

  describe('어느 파일을 줄지', () => {
    it('분석 결과 없이 단위가 MM이면 원본을 품목 번호 이름·원본 형식으로 준다', async () => {
      const order = await queuedOrder();
      const before = Date.now();
      const response = await get(
        order.orderNo,
        order.stl.itemNo,
        order.staff.authorization,
      ).expect(200);
      const after = Date.now();
      const body = productionFileResponseSchema.parse(response.body);
      const stl = await fileOf(order.stl.fileId);
      expect(body).toEqual({
        url: `https://storage.test/${stl.storageKey}?get`,
        expiresAt: body.expiresAt,
        unit: 'MM',
      });
      // 요청 앞뒤 시각 + 5분 사이 (요청이 오래 걸려도 흔들리지 않게)
      const expiresAt = Date.parse(body.expiresAt);
      expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000 - 1_000);
      expect(expiresAt).toBeLessThanOrEqual(after + 300_000);
      expect(storage.calls).toEqual([
        {
          op: 'presignGet',
          key: stl.storageKey,
          options: {
            contentType: 'model/stl',
            fileName: `${order.stl.itemNo}.stl`,
          },
        },
      ]);

      const obj = await fileOf(order.obj.fileId);
      await get(
        order.orderNo,
        order.obj.itemNo,
        order.staff.authorization,
      ).expect(200);
      expect(storage.calls[1]).toEqual({
        op: 'presignGet',
        key: obj.storageKey,
        options: {
          contentType: 'model/obj',
          fileName: `${order.obj.itemNo}.obj`,
        },
      });
    });

    it('분석 결과에 mm 출력용 파일이 있으면 그 파일을 준다 (원본이 INCH여도)', async () => {
      const order = await queuedOrder();
      await harness.db
        .update(s.uploadedFiles)
        .set({ unit: 'INCH' })
        .where(eq(s.uploadedFiles.id, order.stl.fileId));
      await attachAnalysis(order.stl.id, 'analyses/k1/a1/output.stl');
      const mes = await createServiceClient(harness);
      const body = productionFileResponseSchema.parse(
        (
          await get(order.orderNo, order.stl.itemNo, mes.authorization).expect(
            200,
          )
        ).body,
      );
      expect(body.url).toBe(
        'https://storage.test/analyses/k1/a1/output.stl?get',
      );
      expect(storage.calls).toEqual([
        {
          op: 'presignGet',
          key: 'analyses/k1/a1/output.stl',
          options: {
            contentType: 'application/octet-stream',
            fileName: `${order.stl.itemNo}.stl`,
          },
        },
      ]);
    });

    it('분석 결과가 있어도 출력용 파일이 없고 단위가 MM이면 원본을 준다', async () => {
      const order = await queuedOrder();
      await attachAnalysis(order.stl.id, null);
      const stl = await fileOf(order.stl.fileId);
      await get(
        order.orderNo,
        order.stl.itemNo,
        order.staff.authorization,
      ).expect(200);
      expect(storage.calls[0]?.key).toBe(stl.storageKey);
    });

    it('INCH 원본인데 mm 출력용 파일이 없으면 409 UNIT_CONVERSION_REQUIRED', async () => {
      const order = await queuedOrder();
      await harness.db
        .update(s.uploadedFiles)
        .set({ unit: 'INCH' })
        .where(eq(s.uploadedFiles.id, order.stl.fileId));
      expectError(
        await get(order.orderNo, order.stl.itemNo, order.staff.authorization),
        409,
        'UNIT_CONVERSION_REQUIRED',
      );
      expect(storage.calls).toEqual([]);
    });

    it('원본이 삭제된 파일은 출력용 파일이 남아 있어도 410 FILE_DELETED', async () => {
      const order = await queuedOrder();
      await attachAnalysis(order.stl.id, 'analyses/k2/a1/output.stl');
      await harness.db
        .update(s.uploadedFiles)
        .set({ deletedAt: new Date() })
        .where(eq(s.uploadedFiles.id, order.stl.fileId));
      expectError(
        await get(order.orderNo, order.stl.itemNo, order.staff.authorization),
        410,
        'FILE_DELETED',
      );
      expect(storage.calls).toEqual([]);
    });

    it('원본 키가 없는 파일도 주문 생성과 같이 410 FILE_DELETED', async () => {
      const order = await queuedOrder();
      await harness.db
        .update(s.uploadedFiles)
        .set({ storageKey: null })
        .where(eq(s.uploadedFiles.id, order.stl.fileId));
      expectError(
        await get(order.orderNo, order.stl.itemNo, order.staff.authorization),
        410,
        'FILE_DELETED',
      );
      expect(storage.calls).toEqual([]);
    });

    it('저장소 장애는 503 STORAGE_UNAVAILABLE', async () => {
      const order = await queuedOrder();
      storage.failures.presignGet = new StorageUnavailableError();
      expectError(
        await get(order.orderNo, order.stl.itemNo, order.staff.authorization),
        503,
        'STORAGE_UNAVAILABLE',
      );
    });
  });
});
