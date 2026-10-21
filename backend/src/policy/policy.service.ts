import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, count, desc, eq } from 'drizzle-orm';
import { lockActor, type AuthUser } from '../auth/auth.guard';
import { ApiError } from '../common/api-error';
import { DRIZZLE, type Db } from '../db/drizzle.module';
import { pricingPolicies, users } from '../db/schema';
import { writePolicySnapshot } from '../db/seed/import-policy';
import {
  applyChanges,
  selectableLayerHeights,
  validatePolicy,
} from './policy-edit';
import {
  policySnapshotSchema,
  type PolicyChanges,
  type PolicySnapshot,
} from './policy.schema';

const notFound = () =>
  new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', '정책을 찾을 수 없습니다');

/**
 * 재질·후공정·장비·정책 설정 (docs/api.md 4장·9장, docs/erd.md 8장).
 * 조회는 견적 엔진과 같은 ACTIVE 버전 스냅샷 기준. 편집용 테이블은 저장할 때 함께 맞춘다
 */
@Injectable()
export class PolicyService {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  private async active() {
    const [row] = await this.db
      .select({
        snapshot: pricingPolicies.snapshot,
        changeNote: pricingPolicies.changeNote,
        effectiveFrom: pricingPolicies.effectiveFrom,
      })
      .from(pricingPolicies)
      .where(eq(pricingPolicies.status, 'ACTIVE'));
    return (
      row && { ...row, snapshot: policySnapshotSchema.parse(row.snapshot) }
    );
  }

  /** 공개: 활성 재질과 고를 수 있는 두께·후공정. 원가 값(단가·밀도·서포트 계수)은 내보내지 않는다 */
  async publicMaterials() {
    const p = (await this.active())?.snapshot;
    if (!p) return { items: [] };
    const activeFinishes = new Set(
      p.finishes.filter((f) => f.active).map((f) => f.code),
    );
    return {
      items: p.materials
        .filter((m) => m.active)
        .map((m) => ({
          code: m.code,
          name: m.name,
          minWallMm: m.minWallMm,
          layerHeightsMm: selectableLayerHeights(p, m),
          finishes: m.finishesAllowed.filter((c) => activeFinishes.has(c)),
        })),
    };
  }

  async publicFinishes() {
    const p = (await this.active())?.snapshot;
    return {
      items: (p?.finishes ?? [])
        .filter((f) => f.active)
        .map((f) => ({
          code: f.code,
          name: f.name,
          required: f.required,
          leadTimeAddDays: f.leadTimeAddDays,
        })),
    };
  }

  /** 관리: 현재 정책 전체 (비활성 포함). 응답의 version을 다음 수정의 baseVersion으로 쓴다 */
  async current() {
    const row = await this.active();
    if (!row) throw notFound();
    return toPolicyResponse(row);
  }

  async versions(page: number, size: number) {
    const [items, [total]] = await Promise.all([
      this.db
        .select({
          version: pricingPolicies.version,
          status: pricingPolicies.status,
          changeNote: pricingPolicies.changeNote,
          effectiveFrom: pricingPolicies.effectiveFrom,
          publishedByPublicId: users.publicId,
          publishedByName: users.name,
        })
        .from(pricingPolicies)
        .leftJoin(users, eq(users.id, pricingPolicies.publishedBy))
        .orderBy(desc(pricingPolicies.effectiveFrom))
        .limit(size)
        .offset((page - 1) * size),
      this.db.select({ n: count() }).from(pricingPolicies),
    ]);
    return {
      items: items.map(({ publishedByPublicId, publishedByName, ...v }) => ({
        ...v,
        effectiveFrom: v.effectiveFrom.toISOString(),
        publishedBy: publishedByPublicId
          ? { publicId: publishedByPublicId, name: publishedByName }
          : null,
      })),
      page,
      size,
      total: total?.n ?? 0,
    };
  }

  async version(version: string) {
    const [row] = await this.db
      .select({
        status: pricingPolicies.status,
        snapshot: pricingPolicies.snapshot,
        changeNote: pricingPolicies.changeNote,
        effectiveFrom: pricingPolicies.effectiveFrom,
      })
      .from(pricingPolicies)
      .where(eq(pricingPolicies.version, version));
    if (!row) throw notFound();
    return {
      status: row.status,
      ...toPolicyResponse({
        ...row,
        snapshot: policySnapshotSchema.parse(row.snapshot),
      }),
    };
  }

  /**
   * 저장 1번 = 새 버전 1개 (docs/erd.md 8.2). baseVersion이 지금 ACTIVE가 아니면 409 POLICY_VERSION_CONFLICT.
   * ACTIVE 행을 잠근 채 변경 적용 → 검증 → 테이블·새 버전 저장까지 한 트랜잭션
   */
  async save(
    actor: AuthUser,
    baseVersion: string,
    changeNote: string | undefined,
    changes: PolicyChanges,
  ) {
    return this.db.transaction(async (tx) => {
      await lockActor(tx, actor);
      const [base] = await tx
        .select({ snapshot: pricingPolicies.snapshot })
        .from(pricingPolicies)
        .where(
          and(
            eq(pricingPolicies.status, 'ACTIVE'),
            eq(pricingPolicies.version, baseVersion),
          ),
        )
        .for('update');
      if (!base) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'POLICY_VERSION_CONFLICT',
          '다른 관리자가 먼저 정책을 저장했습니다. 새로 불러온 뒤 다시 저장하세요',
        );
      }
      const next = applyChanges(
        policySnapshotSchema.parse(base.snapshot),
        changes,
      );
      validatePolicy(next);
      // 버전 이름 = 저장 시각. 저장은 ACTIVE 행 잠금으로 한 줄로 서므로 겹치지 않는다
      next.version = new Date().toISOString();
      const saved = await writePolicySnapshot(tx, next, {
        changeNote,
        publishedBy: actor.id,
      });
      return toPolicyResponse({
        snapshot: next,
        changeNote: changeNote ?? null,
        effectiveFrom: saved.effectiveFrom,
      });
    });
  }
}

function toPolicyResponse(row: {
  snapshot: PolicySnapshot;
  changeNote: string | null;
  effectiveFrom: Date;
}) {
  return {
    ...row.snapshot,
    changeNote: row.changeNote,
    effectiveFrom: row.effectiveFrom.toISOString(),
  };
}
