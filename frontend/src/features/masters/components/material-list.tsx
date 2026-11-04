'use client';

import type { ReactNode } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/amount';
import type { Finish, Material } from '../api/masters-api';
import { layerKey } from '../utils/material-form';

type MaterialListProps = {
  materials: readonly Material[];
  finishes: readonly Finish[];
  canEdit: boolean;
  onEdit: (material: Material) => void;
  onToggleActive: (material: Material) => void;
};

/** 비활성화할 수 없는 이유. 없으면 null (활성 재질이 1개 이상 남아야 한다, docs/api.md 9장) */
export function materialDeactivateBlock(
  material: Material,
  materials: readonly Material[],
): string | null {
  const otherActive = materials.some(
    (m) => m.active && m.code !== material.code,
  );
  return material.active && !otherActive
    ? '활성 재질이 1개 이상 있어야 해서 마지막 재질은 비활성화할 수 없어요.'
    : null;
}

export function MaterialList({
  materials,
  finishes,
  canEdit,
  onEdit,
  onToggleActive,
}: Readonly<MaterialListProps>) {
  if (materials.length === 0) {
    return (
      <p className="rounded-card border border-border bg-card p-6 text-body text-muted-foreground">
        등록된 재질이 없어요.
        {canEdit && ' 재질 추가 버튼으로 첫 재질을 등록해주세요.'}
      </p>
    );
  }
  const finishName = new Map(finishes.map((f) => [f.code, f.name]));
  return (
    <ul aria-label="재질 목록" className="grid gap-3">
      {materials.map((material) => {
        const block = materialDeactivateBlock(material, materials);
        const toggleLabel = material.active ? '비활성화' : '다시 활성화';
        const layers = Object.entries(material.secPerLayer).sort(
          ([a], [b]) => Number(a) - Number(b),
        );
        return (
          <li
            key={material.code}
            data-active={material.active}
            className="grid gap-4 rounded-card border border-border bg-card p-5"
          >
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-0">
                <h3 className="text-body font-bold">{material.name}</h3>
                <p className="font-mono text-caption text-muted-foreground">
                  {material.code}
                </p>
              </div>
              <Badge
                tone={material.active ? 'success' : 'neutral'}
                icon={null}
                className="ml-auto"
              >
                {material.active ? '사용 중' : '비활성'}
              </Badge>
            </div>

            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Spec term="cm³당 단가">
                <Money amount={material.pricePerCm3Krw} />
              </Spec>
              <Spec term="밀도">{material.densityGCm3} g/cm³</Spec>
              <Spec term="서포트 계수">{material.supportFactor}</Spec>
              <Spec term="최소 벽 두께">{material.minWallMm} mm</Spec>
              <div className="sm:col-span-2 lg:col-span-4">
                <dt className="text-label text-muted-foreground">
                  레이어 두께별 출력 시간
                </dt>
                <dd className="flex flex-wrap gap-x-4 gap-y-1">
                  {layers.map(([height, seconds]) => (
                    <span key={height} className="tabular-nums">
                      {layerKey(Number(height))}mm · {seconds}초
                    </span>
                  ))}
                </dd>
              </div>
              <div className="sm:col-span-2 lg:col-span-4">
                <dt className="text-label text-muted-foreground">
                  허용 후공정
                </dt>
                <dd className="flex flex-wrap gap-1.5 pt-1">
                  {material.finishesAllowed.length === 0 ? (
                    <span className="text-label text-muted-foreground">
                      없음
                    </span>
                  ) : (
                    material.finishesAllowed.map((code) => (
                      <Badge key={code}>{finishName.get(code) ?? code}</Badge>
                    ))
                  )}
                </dd>
              </div>
            </dl>

            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  aria-label={`편집 ${material.name}`}
                  onClick={() => onEdit(material)}
                >
                  편집
                </Button>
                <Button
                  size="sm"
                  variant={material.active ? 'danger' : 'soft'}
                  disabled={block !== null}
                  aria-label={`${toggleLabel} ${material.name}`}
                  aria-describedby={
                    block ? `${material.code}-block` : undefined
                  }
                  onClick={() => onToggleActive(material)}
                >
                  {toggleLabel}
                </Button>
                {block && (
                  <p
                    id={`${material.code}-block`}
                    className="text-caption text-muted-foreground"
                  >
                    {block}
                  </p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Spec({
  term,
  children,
}: Readonly<{ term: string; children: ReactNode }>) {
  return (
    <div>
      <dt className="text-label text-muted-foreground">{term}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}
