import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import type { PolicyChanges, PolicySnapshot } from './policy.schema';

type Issue = { path: string; reason: string };
type Kind = 'materials' | 'finishes' | 'machineProfiles';
const KINDS: Kind[] = ['materials', 'finishes', 'machineProfiles'];

function invalid(fields: Issue[]): ApiError {
  return new ApiError(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_FAILED',
    '정책을 저장할 수 없습니다',
    { fields },
  );
}

/**
 * 현재 스냅샷에 변경을 적용한 새 스냅샷 (원본은 그대로). 추가는 없는 code만, 수정은 있는 code만 → 아니면 400.
 * 삭제는 없다 (`active: false`로 비활성화만, docs/api.md 9장)
 */
export function applyChanges(
  current: PolicySnapshot,
  changes: PolicyChanges,
): PolicySnapshot {
  const next = structuredClone(current);
  const issues: Issue[] = [];
  for (const kind of KINDS) {
    const rows: { code: string }[] = next[kind];
    const seen = new Set<string>();
    // 이 행을 적용해도 되면 true
    const touch = (op: 'add' | 'update', i: number, rowCode: string) => {
      const before = issues.length;
      const path = `${kind}.${i}.code`;
      if (seen.has(rowCode)) issues.push({ path, reason: '같은 요청에 중복' });
      seen.add(rowCode);
      const exists = rows.some((r) => r.code === rowCode);
      if (op === 'add' && exists) issues.push({ path, reason: '이미 있음' });
      if (op === 'update' && !exists) issues.push({ path, reason: '없음' });
      return issues.length === before;
    };
    const adds: { code: string }[] = changes.add?.[kind] ?? [];
    const updates: { code: string }[] = changes.update?.[kind] ?? [];
    adds.forEach((row, i) => {
      if (touch('add', i, row.code)) rows.push(row);
    });
    updates.forEach((patch, i) => {
      if (!touch('update', i, patch.code)) return;
      const target = rows.find((r) => r.code === patch.code);
      if (target) Object.assign(target, patch);
    });
  }
  if (issues.length) throw invalid(issues);
  Object.assign(next.settings, changes.settings);
  return next;
}

/** 저장 시 검증 (docs/erd.md 8.2). 필드 형식은 zod가 이미 봤고, 여기서는 항목 사이의 규칙만 본다 */
export function validatePolicy(p: PolicySnapshot): void {
  const issues: Issue[] = [];
  const finishByCode = new Map(p.finishes.map((f) => [f.code, f]));
  const required = p.finishes.filter((f) => f.required);

  required
    .filter((f) => !f.active)
    .forEach((f) =>
      issues.push({
        path: `finishes.${f.code}.active`,
        reason: '필수 후공정은 비활성화할 수 없음',
      }),
    );
  for (const m of p.materials) {
    const unknown = m.finishesAllowed.filter((c) => !finishByCode.has(c));
    if (unknown.length) {
      issues.push({
        path: `materials.${m.code}.finishesAllowed`,
        reason: `없는 후공정: ${unknown.join(', ')}`,
      });
    }
    const missing = required.filter((f) => !m.finishesAllowed.includes(f.code));
    if (m.active && missing.length) {
      issues.push({
        path: `materials.${m.code}.finishesAllowed`,
        reason: `필수 후공정 빠짐: ${missing.map((f) => f.code).join(', ')}`,
      });
    }
  }
  if (!p.materials.some((m) => m.active)) {
    issues.push({ path: 'materials', reason: '활성 재질이 1개 이상 필요' });
  }
  if (!p.machineProfiles.some((m) => m.active)) {
    issues.push({
      path: 'machineProfiles',
      reason: '활성 장비가 1개 이상 필요',
    });
  }
  const defaultCode = p.settings.PRICING.default_machine_code;
  const machine = p.machineProfiles.find((m) => m.code === defaultCode);
  if (!machine?.active) {
    issues.push({
      path: 'settings.PRICING.default_machine_code',
      reason: '활성 장비여야 함',
    });
  } else if (!machine.layerHeightsMm.includes(machine.defaultLayerHeightMm)) {
    issues.push({
      path: `machineProfiles.${machine.code}.defaultLayerHeightMm`,
      reason: 'layerHeightsMm 안의 값이어야 함',
    });
  } else {
    // 고를 두께가 없는 활성 재질은 모든 견적이 '지원하지 않는 두께'로 실패한다 (8.5)
    p.materials
      .filter((m) => m.active && !selectableLayerHeights(p, m).length)
      .forEach((m) =>
        issues.push({
          path: `materials.${m.code}.secPerLayer`,
          reason: '기본 장비 layerHeightsMm와 겹치는 두께가 1개 이상 필요',
        }),
      );
  }
  // 일치 이력이 없을 때 이 값을 그대로 써서 허용 범위·경계 검토를 건너뛰므로 범위 안이어야 한다
  const rag = p.settings.RAG;
  if (
    rag.default_when_no_match < rag.clamp_min ||
    rag.default_when_no_match > rag.clamp_max
  ) {
    issues.push({
      path: 'settings.RAG.default_when_no_match',
      reason: 'clamp_min 이상 clamp_max 이하여야 함',
    });
  }
  if (issues.length) throw invalid(issues);
}

/** 고객이 고를 수 있는 레이어 두께 = 재질이 지원하는 두께 ∩ 기본 장비 두께 (docs/erd.md 8.5) */
export function selectableLayerHeights(
  p: PolicySnapshot,
  material: PolicySnapshot['materials'][number],
): number[] {
  const machine = p.machineProfiles.find(
    (m) => m.code === p.settings.PRICING.default_machine_code,
  );
  return (machine?.layerHeightsMm ?? [])
    .filter((h) => h.toFixed(2) in material.secPerLayer)
    .sort((a, b) => a - b);
}
