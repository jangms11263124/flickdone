import type { TestingModuleBuilder } from '@nestjs/testing';
import { eq } from 'drizzle-orm';
import * as s from '../../src/db/schema';
import { writePolicySnapshot } from '../../src/db/seed/import-policy';
import { ShapeEmbeddingProvider } from '../../src/quotes/quote-rag.service';
import {
  createOrderAuthHarness,
  type OrderAuthHarness,
} from './order-auth.fixture';
import { samplePricingPolicy } from './pricing-policy.sample';

/**
 * 견적 시험용 실제 앱. 일회용 DB에 저장소의 기본 가격 정책을 활성 정책으로 넣는다.
 * 정책을 넣다 실패하면 만든 앱·DB를 닫고 오류를 그대로 던진다.
 */
export async function createPricedHarness(
  configure?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
): Promise<OrderAuthHarness> {
  const harness = await createOrderAuthHarness(configure);
  try {
    await harness.db.transaction((tx) =>
      writePolicySnapshot(tx, samplePricingPolicy, {}),
    );
  } catch (error) {
    await harness.close();
    throw error;
  }
  return harness;
}

/** 활성 가격 정책의 id */
export async function activePolicyId(harness: OrderAuthHarness) {
  const [policy] = await harness.db
    .select({ id: s.pricingPolicies.id })
    .from(s.pricingPolicies)
    .where(eq(s.pricingPolicies.status, 'ACTIVE'));
  if (!policy) throw new Error('활성 가격 정책이 없습니다');
  return policy.id;
}

/** 형상 임베딩만 고정값([1, 0], quote-test-v1)으로 바꾼다. 나머지 견적 계산은 실제 구현이다 */
export const withFixedEmbedding = (builder: TestingModuleBuilder) =>
  builder.overrideProvider(ShapeEmbeddingProvider).useValue({
    embeddingVersion: 'quote-test-v1',
    embedShape: () =>
      Promise.resolve({
        vector: [1, 0],
        embeddingVersion: 'quote-test-v1',
      }),
  });
