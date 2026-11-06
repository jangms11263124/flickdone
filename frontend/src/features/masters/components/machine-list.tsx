'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/amount';
import type { MachineProfile, Policy } from '../api/masters-api';
import { machineToggleBlock } from '../utils/machine-form';

export function MachineList({
  policy,
  canEdit,
  onEdit,
  onToggleActive,
}: Readonly<{
  policy: Policy;
  canEdit: boolean;
  onEdit: (machine: MachineProfile) => void;
  onToggleActive: (machine: MachineProfile) => void;
}>) {
  if (!policy.machineProfiles.length) return <p>등록된 장비가 없어요.</p>;
  return (
    <ul aria-label="장비 목록" className="grid gap-3">
      {policy.machineProfiles.map((machine) => {
        const block = machineToggleBlock(machine, policy);
        const toggleLabel = machine.active ? '비활성화' : '다시 활성화';
        return (
          <li
            key={machine.code}
            className="grid gap-4 rounded-card border border-border bg-card p-5"
          >
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="text-body font-bold">{machine.name}</h3>
              <span className="font-mono text-caption text-muted-foreground">
                {machine.code}
              </span>
              <Badge tone={machine.active ? 'success' : 'neutral'}>
                {machine.active ? '사용 중' : '비활성'}
              </Badge>
              {machine.code ===
                policy.settings.PRICING.default_machine_code && (
                <Badge tone="info">기본 장비</Badge>
              )}
            </div>
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-label text-muted-foreground">
                  빌드 크기 (X × Y × Z)
                </dt>
                <dd className="tabular-nums">
                  {machine.buildXMm} × {machine.buildYMm} × {machine.buildZMm}{' '}
                  mm
                </dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">설정 시간</dt>
                <dd className="tabular-nums">{machine.setupSeconds}초</dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">
                  시간당 요금
                </dt>
                <dd className="tabular-nums">
                  <Money amount={machine.hourlyRateKrw} />
                </dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">
                  지원 레이어 두께
                </dt>
                <dd className="tabular-nums">
                  {machine.layerHeightsMm.map((n) => n.toFixed(2)).join(', ')}{' '}
                  mm
                </dd>
              </div>
              <div>
                <dt className="text-label text-muted-foreground">
                  기본 레이어 두께
                </dt>
                <dd className="tabular-nums">
                  {machine.defaultLayerHeightMm.toFixed(2)} mm
                </dd>
              </div>
            </dl>
            {canEdit && (
              <div className="grid gap-2">
                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    size="sm"
                    aria-label={`편집 ${machine.name}`}
                    onClick={() => onEdit(machine)}
                  >
                    편집
                  </Button>
                  <Button
                    size="sm"
                    disabled={!!block}
                    aria-label={`${toggleLabel} ${machine.name}`}
                    aria-describedby={
                      block ? `machine-block-${machine.code}` : undefined
                    }
                    onClick={() => onToggleActive(machine)}
                  >
                    {toggleLabel}
                  </Button>
                </div>
                {block && (
                  <p
                    id={`machine-block-${machine.code}`}
                    className="text-label text-muted-foreground"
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
