import { randomUUID } from 'node:crypto';
import type { Db } from '../../src/db/drizzle.module';
import type { OrderActor } from '../../src/orders/order-authentication';
import * as s from '../../src/db/schema';
import { samplePricingPolicy } from './pricing-policy.sample';

let fixtureIndex = 0;

async function createFixtureItem(
  db: Db,
  context: {
    userId: string;
    tag: string;
    quoteId: string;
    revisionId: string;
    warn: boolean;
  },
  index: number,
  itemNo: number,
) {
  const { userId, tag, quoteId, revisionId, warn } = context;
  const [file] = await db
    .insert(s.uploadedFiles)
    .values({
      id: randomUUID(),
      publicId: `fil_${tag}_${index}`,
      ownerId: userId,
      kind: 'MODEL',
      format: index ? 'OBJ' : 'STL',
      originalName: `fixture-${index}.${index ? 'obj' : 'stl'}`,
      uploadKey: `test-upload/${tag}/${index}`,
      storageKey: `test-files/${tag}/${index}`,
      unit: 'MM',
      status: 'UPLOADED',
    })
    .returning();
  if (!file) throw new Error('fixture file missing');
  const [item] = await db
    .insert(s.quoteItems)
    .values({
      id: randomUUID(),
      quoteId,
      itemNo,
      fileId: file.id,
      materialCode: 'STD_GREY',
      quantity: 99,
    })
    .returning();
  if (!item) throw new Error('fixture item missing');
  const [snapshot] = await db
    .insert(s.quoteRevisionItems)
    .values({
      id: randomUUID(),
      quoteRevisionId: revisionId,
      quoteId,
      quoteItemId: item.id,
      itemNo,
      fileId: file.id,
      calcStatus: 'COMPUTED',
      pricingSource: 'ENGINE',
      materialCode: 'STD_GREY',
      quantity: 10,
      finishCodes: ['BASIC_POST'],
      layerHeightMm: '0.10',
      orientation: 'ORIGINAL',
      unitPriceKrw: index ? 1300 : 1000,
      quantityDiscountRate: '1.0000',
      lineFixedCostKrw: 2000,
      lineTotalKrw: index ? 15000 : 12000,
      leadTimeBusinessDays: 5,
      dfmVerdict: warn && !index ? 'WARN' : 'PASS',
    })
    .returning();
  if (!snapshot) throw new Error('fixture snapshot missing');
  return { file, snapshot };
}

export async function createOrderFixture(
  db: Db,
  options: {
    warn?: boolean;
    dueDate?: Date;
    owner?: typeof s.users.$inferSelect;
  } = {},
) {
  const userId = options.owner?.id ?? randomUUID();
  const tag = randomUUID().replaceAll('-', '').slice(0, 12);
  const actor: OrderActor = { userId, role: 'CUSTOMER', tokenVersion: 0 };
  const user =
    options.owner ??
    (
      await db
        .insert(s.users)
        .values({
          id: userId,
          publicId: `usr_${tag}`,
          email: `${tag}@example.invalid`,
          role: 'CUSTOMER',
          status: 'ACTIVE',
        })
        .returning()
    )[0];
  if (!user) throw new Error('fixture user missing');
  const [policy] = await db
    .insert(s.pricingPolicies)
    .values({
      id: randomUUID(),
      version: `fixture-${tag}`,
      status: 'RETIRED',
      snapshot: samplePricingPolicy,
    })
    .returning();
  if (!policy) throw new Error('fixture policy missing');
  const quoteNo = `Q-261020-${String(++fixtureIndex).padStart(4, '0')}`;
  const [quote] = await db
    .insert(s.quotes)
    .values({
      id: randomUUID(),
      quoteNo,
      customerId: userId,
      status: 'QUOTED',
      currentRevisionNo: 1,
      expiresAt: new Date(Date.now() + 86400000),
    })
    .returning();
  if (!quote) throw new Error('fixture quote missing');
  const [revision] = await db
    .insert(s.quoteRevisions)
    .values({
      id: randomUUID(),
      quoteId: quote.id,
      revisionNo: 1,
      pricingPolicyId: policy.id,
      machineProfileCode: 'SLA_F4',
      createdByType: 'CUSTOMER',
      vatRate: '0.1000',
      itemsTotalKrw: 27000,
      totalKrw: 27000,
      vatKrw: 2700,
      leadTimeBusinessDays: 5,
      requestedDueDate: options.dueDate,
    })
    .returning();
  if (!revision) throw new Error('fixture revision missing');
  const files: (typeof s.uploadedFiles.$inferSelect)[] = [];
  const revisionItems: (typeof s.quoteRevisionItems.$inferSelect)[] = [];
  const itemContext = {
    userId,
    tag,
    quoteId: quote.id,
    revisionId: revision.id,
    warn: options.warn ?? false,
  };
  for (const [index, itemNo] of [1, 3].entries()) {
    const { file, snapshot } = await createFixtureItem(
      db,
      itemContext,
      index,
      itemNo,
    );
    files.push(file);
    revisionItems.push(snapshot);
  }
  if (options.warn) {
    if (!revisionItems[0]) throw new Error('fixture warning target missing');
    await db.insert(s.dfmResults).values({
      id: randomUUID(),
      quoteRevisionItemId: revisionItems[0].id,
      ruleCode: 'MIN_WALL',
      verdict: 'WARN',
    });
  }
  return {
    actor,
    user,
    quote,
    revision,
    files,
    revisionItems,
    command: { quoteNo, revisionNo: 1 },
  };
}
