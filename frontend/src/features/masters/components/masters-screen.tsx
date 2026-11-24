'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Info, Plus } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { PageHeader } from '@/components/layout/page-header';
import { Button, buttonVariants } from '@/components/ui/button';
import { useSession } from '@/features/auth/hooks/use-session';
import { isApiError } from '@/lib/api';
import { formatKstDateTime } from '@/lib/format';
import {
  patchFinishes,
  patchMaterials,
  patchMachine,
  type MachineProfile,
  type Finish,
  type Material,
  type Policy,
} from '../api/masters-api';
import { usePolicy } from '../hooks/use-policy';
import { FinishDialog } from './finish-dialog';
import { FinishList } from './finish-list';
import { MaterialDialog } from './material-dialog';
import { MaterialList } from './material-list';
import { StatusDialog } from './status-dialog';
import { MachineDialog } from './machine-dialog';
import { MachineList } from './machine-list';

type OpenDialog =
  | { kind: 'machine'; machine?: MachineProfile }
  | { kind: 'machine-status'; machine: MachineProfile }
  | { kind: 'material'; material?: Material }
  | { kind: 'finish'; finish?: Finish }
  | { kind: 'material-status'; material: Material }
  | { kind: 'finish-status'; finish: Finish };

const TAB_CLASS =
  'min-h-11 border-b-2 border-transparent px-4 text-label font-semibold text-muted-foreground transition-colors hover:text-foreground data-[state=active]:border-primary data-[state=active]:text-foreground';

const note = (changeNote: string | undefined) =>
  changeNote ? { changeNote } : {};

/**
 * 11 재질 · 후공정 관리 (F4-02, S15P31D110-76). 현재 정책(GET /admin/policy)을 보여 주고,
 * ADMIN은 추가·편집·비활성화로 새 정책 버전을 저장한다. OPERATOR는 조회만 한다(docs/fe/55-backoffice-auth.md).
 * 저장 1번 = 정책 버전 1개이며 저장하면 바로 견적 엔진에 반영된다.
 */
export function MastersScreen() {
  const { user } = useSession();
  const canEdit = user?.role === 'ADMIN';
  const { state, reload, replace } = usePolicy();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState('materials');

  // 401·403은 백오피스 오류 화면(error.tsx)이 안내한다. 이벤트 밖(렌더)에서 던져야 오류 경계가 받는다
  if (
    state.status === 'error' &&
    isApiError(state.error) &&
    (state.error.status === 401 || state.error.status === 403)
  ) {
    throw state.error;
  }

  const policy = state.status === 'ready' ? state.policy : null;
  const open = (next: OpenDialog) => {
    setNotice(null);
    setDialog(next);
  };
  const saved = (next: Policy, message: string) => {
    replace(next);
    setDialog(null);
    setNotice(
      `${message} 정책 버전 ${formatKstDateTime(next.version)}으로 저장했고 바로 견적에 반영돼요.`,
    );
  };
  const conflict = () => {
    setDialog(null);
    setNotice(
      '최신 정책을 다시 불러왔어요. 바뀐 내용을 확인한 뒤 다시 저장해주세요.',
    );
    reload();
  };

  return (
    <>
      <PageHeader
        title="재질 · 후공정 · 장비"
        meta={policy && `정책 버전 ${formatKstDateTime(policy.version)}`}
      />
      <div className="grid gap-6 p-4 md:p-8">
        <div className="flex justify-end">
          <Link
            href="/backoffice/admin/pricing-policies"
            className={buttonVariants({ size: 'sm' })}
          >
            단가 정책 · 버전 이력
          </Link>
        </div>
        {!canEdit && (
          <p className="flex items-start gap-2 rounded-field bg-secondary px-4 py-3 text-label text-muted-foreground">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            조회만 할 수 있어요. 재질과 후공정, 장비는 관리자만 수정할 수
            있어요.
          </p>
        )}
        {notice && (
          <p
            role="status"
            className="rounded-field bg-success-bg px-4 py-3 text-label text-success"
          >
            {notice}
          </p>
        )}

        {state.status === 'loading' && (
          <p role="status">재질과 후공정, 장비를 불러오는 중이에요.</p>
        )}
        {state.status === 'error' && (
          <div role="alert" className="grid justify-items-start gap-4">
            <p>
              {isApiError(state.error) && state.error.status === 404
                ? '아직 등록된 정책이 없어요.'
                : '재질과 후공정, 장비를 불러오지 못했어요.'}
            </p>
            <Button onClick={reload}>다시 시도</Button>
          </div>
        )}

        {policy && (
          <Tabs.Root value={tab} onValueChange={setTab} className="grid gap-5">
            <Tabs.List
              aria-label="재질 · 후공정 · 장비"
              className="flex border-b border-border"
            >
              <Tabs.Trigger value="materials" className={TAB_CLASS}>
                재질 {policy.materials.length}개
              </Tabs.Trigger>
              <Tabs.Trigger value="finishes" className={TAB_CLASS}>
                후공정 {policy.finishes.length}개
              </Tabs.Trigger>
              <Tabs.Trigger value="machines" className={TAB_CLASS}>
                장비 {policy.machineProfiles.length}개
              </Tabs.Trigger>
            </Tabs.List>

            <Tabs.Content value="materials" className="grid gap-4">
              {canEdit && (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    onClick={() => open({ kind: 'material' })}
                  >
                    <Plus aria-hidden="true" />
                    재질 추가
                  </Button>
                </div>
              )}
              <MaterialList
                materials={policy.materials}
                finishes={policy.finishes}
                canEdit={canEdit}
                onEdit={(material) => open({ kind: 'material', material })}
                onToggleActive={(material) =>
                  open({ kind: 'material-status', material })
                }
              />
            </Tabs.Content>

            <Tabs.Content value="finishes" className="grid gap-4">
              {canEdit && (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    onClick={() => open({ kind: 'finish' })}
                  >
                    <Plus aria-hidden="true" />
                    후공정 추가
                  </Button>
                </div>
              )}
              <FinishList
                finishes={policy.finishes}
                canEdit={canEdit}
                onEdit={(finish) => open({ kind: 'finish', finish })}
                onToggleActive={(finish) =>
                  open({ kind: 'finish-status', finish })
                }
              />
            </Tabs.Content>
            <Tabs.Content value="machines" className="grid gap-4">
              {canEdit && (
                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    onClick={() => open({ kind: 'machine' })}
                  >
                    <Plus aria-hidden="true" />
                    장비 추가
                  </Button>
                </div>
              )}
              <MachineList
                policy={policy}
                canEdit={canEdit}
                onEdit={(machine) => open({ kind: 'machine', machine })}
                onToggleActive={(machine) =>
                  open({ kind: 'machine-status', machine })
                }
              />
            </Tabs.Content>
          </Tabs.Root>
        )}
      </div>

      {policy && canEdit && dialog?.kind === 'machine' && (
        <MachineDialog
          key={dialog.machine?.code ?? 'new'}
          policy={policy}
          machine={dialog.machine}
          onClose={() => setDialog(null)}
          onSaved={saved}
          onConflict={conflict}
        />
      )}
      {policy && canEdit && dialog?.kind === 'machine-status' && (
        <StatusDialog
          title={`‘${dialog.machine.name}’ 장비를 ${dialog.machine.active ? '비활성화' : '다시 활성화'}할까요?`}
          description="기본 장비는 단가 정책에서 다른 장비로 바꾼 뒤 비활성화할 수 있어요. 이미 확정된 견적은 유지돼요."
          confirmLabel={dialog.machine.active ? '비활성화' : '활성화'}
          danger={dialog.machine.active}
          successMessage="장비 상태를 변경했어요."
          save={(changeNote) =>
            patchMachine(
              { baseVersion: policy.version, ...note(changeNote) },
              dialog.machine.code,
              { active: !dialog.machine.active },
            )
          }
          onClose={() => setDialog(null)}
          onSaved={saved}
          onConflict={conflict}
        />
      )}
      {policy && canEdit && dialog?.kind === 'material' && (
        <MaterialDialog
          key={dialog.material?.code ?? 'new'}
          policy={policy}
          material={dialog.material}
          onClose={() => setDialog(null)}
          onSaved={saved}
          onConflict={conflict}
        />
      )}
      {policy && canEdit && dialog?.kind === 'finish' && (
        <FinishDialog
          key={dialog.finish?.code ?? 'new'}
          policy={policy}
          finish={dialog.finish}
          onClose={() => setDialog(null)}
          onSaved={saved}
          onConflict={conflict}
        />
      )}
      {policy && canEdit && dialog?.kind === 'material-status' && (
        <MaterialStatusDialog
          policy={policy}
          material={dialog.material}
          onClose={() => setDialog(null)}
          onSaved={saved}
          onConflict={conflict}
        />
      )}
      {policy && canEdit && dialog?.kind === 'finish-status' && (
        <FinishStatusDialog
          policy={policy}
          finish={dialog.finish}
          onClose={() => setDialog(null)}
          onSaved={saved}
          onConflict={conflict}
        />
      )}
    </>
  );
}

type StatusProps = {
  policy: Policy;
  onClose: () => void;
  onSaved: (policy: Policy, message: string) => void;
  onConflict: () => void;
};

const DEACTIVATE_EFFECT =
  '삭제되지는 않고, 새 견적과 옵션 변경에서 고를 수 없게 돼요. 이미 확정된 견적은 유효기간 동안 그대로 구매할 수 있어요.';

function MaterialStatusDialog({
  policy,
  material,
  ...handlers
}: Readonly<StatusProps & { material: Material }>) {
  const next = !material.active;
  return (
    <StatusDialog
      {...handlers}
      title={`‘${material.name}’ 재질을 ${next ? '다시 활성화' : '비활성화'}할까요?`}
      description={
        next
          ? '다시 활성화하면 새 견적에서 이 재질을 고를 수 있어요.'
          : DEACTIVATE_EFFECT
      }
      confirmLabel={next ? '활성화' : '비활성화'}
      danger={!next}
      successMessage={`‘${material.name}’ 재질을 ${next ? '다시 활성화' : '비활성화'}했어요.`}
      save={(changeNote) =>
        patchMaterials({ baseVersion: policy.version, ...note(changeNote) }, [
          { code: material.code, active: next },
        ])
      }
    />
  );
}

function FinishStatusDialog({
  policy,
  finish,
  ...handlers
}: Readonly<StatusProps & { finish: Finish }>) {
  const next = !finish.active;
  return (
    <StatusDialog
      {...handlers}
      title={`‘${finish.name}’ 후공정을 ${next ? '다시 활성화' : '비활성화'}할까요?`}
      description={
        next
          ? '다시 활성화하면 새 견적에서 이 후공정을 고를 수 있어요.'
          : DEACTIVATE_EFFECT
      }
      confirmLabel={next ? '활성화' : '비활성화'}
      danger={!next}
      successMessage={`‘${finish.name}’ 후공정을 ${next ? '다시 활성화' : '비활성화'}했어요.`}
      save={(changeNote) =>
        patchFinishes({ baseVersion: policy.version, ...note(changeNote) }, [
          { code: finish.code, active: next },
        ])
      }
    />
  );
}
