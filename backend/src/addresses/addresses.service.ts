import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { publicId } from '../auth/auth-crypto';
import { assertActiveActor, type AuthUser } from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import type { Tx } from '../common/idempotency.service';
import { uuidv7 } from '../common/uuid';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { userAddresses, users } from '../db/schema';
import {
  ADDRESS_LIMIT,
  type AddressListResponse,
  type AddressResponse,
  type CreateAddressCommand,
  type UpdateAddressCommand,
} from './addresses.schema';

const addressColumns = {
  addressId: userAddresses.publicId,
  label: userAddresses.label,
  recipientName: userAddresses.recipientName,
  phone: userAddresses.recipientPhone,
  postalCode: userAddresses.postalCode,
  address1: userAddresses.address1,
  address2: userAddresses.address2,
  note: userAddresses.note,
  isDefault: userAddresses.isDefault,
};

function notFound(): ApiError {
  return new ApiError(
    HttpStatus.NOT_FOUND,
    'NOT_FOUND',
    '배송지를 찾을 수 없습니다',
  );
}

/**
 * 회원 배송지 목록 (docs/api.md 2장 배송지, docs/erd.md 5.14). 본인 것만 다룬다(남의 배송지는 404).
 * 쓰기는 모두 회원 행을 배타 잠금으로 잡고 한다 → 개수 상한과 '기본 배송지는 하나'가 동시 요청에도 지켜지고,
 * 탈퇴(같은 행 배타 잠금)와 겹치지 않는다 (ERD 4.6 상한 검사 · 5.10)
 */
@Injectable()
export class AddressesService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  async list(actor: AuthUser): Promise<AddressListResponse> {
    const items = await this.db
      .select(addressColumns)
      .from(userAddresses)
      .where(eq(userAddresses.userId, actor.id))
      .orderBy(
        desc(userAddresses.isDefault),
        desc(userAddresses.createdAt),
        desc(userAddresses.id),
      );
    return { items, limit: ADDRESS_LIMIT };
  }

  create(
    actor: AuthUser,
    command: CreateAddressCommand,
  ): Promise<AddressResponse> {
    return this.db.transaction(async (tx) => {
      await lockAccount(tx, actor);
      const existing = await tx
        .select({ id: userAddresses.id })
        .from(userAddresses)
        .where(eq(userAddresses.userId, actor.id));
      if (existing.length >= ADDRESS_LIMIT)
        throw new ApiError(
          HttpStatus.CONFLICT,
          'ADDRESS_LIMIT_REACHED',
          `배송지는 ${ADDRESS_LIMIT}개까지 저장할 수 있습니다`,
          { limit: ADDRESS_LIMIT },
        );
      // 첫 배송지는 늘 기본 배송지 → 배송지가 있으면 기본 배송지도 있다
      const isDefault = existing.length === 0 || command.isDefault === true;
      if (isDefault) await clearDefault(tx, actor.id);
      const [created] = await tx
        .insert(userAddresses)
        .values({
          id: uuidv7(),
          publicId: publicId('adr'),
          userId: actor.id,
          label: command.label ?? null,
          recipientName: command.recipientName,
          recipientPhone: command.phone,
          postalCode: command.postalCode,
          address1: command.address1,
          address2: command.address2,
          note: command.note ?? null,
          isDefault,
        })
        .returning(addressColumns);
      if (!created) throw new Error('배송지를 저장하지 못했습니다.');
      return created;
    });
  }

  update(
    actor: AuthUser,
    addressId: string,
    command: UpdateAddressCommand,
  ): Promise<AddressResponse> {
    return this.db.transaction(async (tx) => {
      await lockAccount(tx, actor);
      const owned = and(
        eq(userAddresses.publicId, addressId),
        eq(userAddresses.userId, actor.id),
      );
      const [current] = await tx
        .select({ id: userAddresses.id, isDefault: userAddresses.isDefault })
        .from(userAddresses)
        .where(owned);
      if (!current) throw notFound();
      const makeDefault = command.isDefault === true && !current.isDefault;
      if (makeDefault) await clearDefault(tx, actor.id);
      const [updated] = await tx
        .update(userAddresses)
        .set({
          // 보내지 않은 항목(undefined)은 drizzle이 건너뛴다. null은 지운다(이름·배송 요청)
          label: command.label,
          recipientName: command.recipientName,
          recipientPhone: command.phone,
          postalCode: command.postalCode,
          address1: command.address1,
          address2: command.address2,
          note: command.note,
          ...(makeDefault && { isDefault: true }),
          updatedAt: new Date(),
        })
        .where(owned)
        .returning(addressColumns);
      if (!updated) throw notFound();
      return updated;
    });
  }

  remove(actor: AuthUser, addressId: string): Promise<void> {
    return this.db.transaction(async (tx) => {
      await lockAccount(tx, actor);
      const [removed] = await tx
        .delete(userAddresses)
        .where(
          and(
            eq(userAddresses.publicId, addressId),
            eq(userAddresses.userId, actor.id),
          ),
        )
        .returning({ isDefault: userAddresses.isDefault });
      if (!removed) throw notFound();
      if (!removed.isDefault) return;
      // 기본 배송지를 지우면 가장 최근에 추가한 배송지가 기본이 된다
      const [next] = await tx
        .select({ id: userAddresses.id })
        .from(userAddresses)
        .where(eq(userAddresses.userId, actor.id))
        .orderBy(desc(userAddresses.createdAt), desc(userAddresses.id))
        .limit(1);
      if (next)
        await tx
          .update(userAddresses)
          .set({ isDefault: true })
          .where(eq(userAddresses.id, next.id));
    });
  }
}

/** 회원 행을 배타 잠금으로 잡고 계정 상태·역할·tokenVersion을 다시 확인한다 (ERD 5.10). 어긋나면 401 */
async function lockAccount(tx: Tx, actor: AuthUser): Promise<void> {
  const [account] = await tx
    .select({
      role: users.role,
      status: users.status,
      tokenVersion: users.tokenVersion,
      deletedAt: users.deletedAt,
    })
    .from(users)
    .where(eq(users.id, actor.id))
    .for('update');
  assertActiveActor(account, actor, '다시 로그인하세요');
}

/** 그 회원의 기본 배송지 표시를 내린다. 회원 행을 잠근 뒤에만 부른다 */
async function clearDefault(tx: Tx, userId: string): Promise<void> {
  await tx
    .update(userAddresses)
    .set({ isDefault: false })
    .where(
      and(eq(userAddresses.userId, userId), eq(userAddresses.isDefault, true)),
    );
}
