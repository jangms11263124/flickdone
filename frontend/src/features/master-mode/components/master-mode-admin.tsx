'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/layout/page-header';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { putToStorage } from '@/features/files/api/files-api';
import {
  completeDemoModel,
  DEMO_DELAY_RANGE,
  DFM_CHECK_CHANGED,
  fetchDemoSettings,
  reanalyzeDemoModel,
  requestDemoModelUpload,
  updateDemoSettings,
  type DemoSettings,
} from '../api/master-mode-api';
import {
  BLOCKER_TEXT,
  emailsOf,
  formOf,
  modelFileProblem,
  saveFailure,
  uploadFailure,
  validateDemoForm,
  type DemoForm,
  type DemoFormErrors,
} from '../utils/master-mode-form';

type Notice = { tone: 'success' | 'error'; text: string };
type State =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; settings: DemoSettings };

/** 분석 중이면 이 간격으로 다시 불러 끝난 것을 보인다 */
const POLL_MS = 3_000;

const ANALYSIS: Record<string, { text: string; tone: BadgeTone }> = {
  QUEUED: { text: '분석 대기', tone: 'info' },
  RUNNING: { text: '분석 중', tone: 'info' },
  SUCCEEDED: { text: '분석 완료', tone: 'success' },
  FAILED: { text: '분석 실패', tone: 'danger' },
};

const SECTION = 'grid gap-4 rounded-card border border-border bg-card p-5';

/**
 * 말로 만들기 마스터 모드 (관리자 전용). 켜면 지정한 고객의 말로 만들기 요청이 정한 시간 뒤 이 모델로 끝난다.
 * 모델은 올릴 때 형상 분석(DFM)을 미리 돌려 두고, 고객이 결과를 확정하면 그 결과를 그대로 쓴다
 */
export function MasterModeAdmin() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [form, setForm] = useState<DemoForm | null>(null);
  const [errors, setErrors] = useState<DemoFormErrors>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<
    'save' | 'toggle' | 'dfm' | 'upload' | 'reanalyze' | null
  >(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const apply = useCallback((settings: DemoSettings, resetForm: boolean) => {
    setState({ status: 'ready', settings });
    if (resetForm) setForm(formOf(settings));
  }, []);

  const load = useCallback(
    async (signal?: AbortSignal, resetForm = true) => {
      try {
        apply(await fetchDemoSettings(signal), resetForm);
      } catch {
        if (!signal?.aborted && resetForm) setState({ status: 'error' });
      }
    },
    [apply],
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchDemoSettings(controller.signal).then(
      (settings) => {
        if (!controller.signal.aborted) apply(settings, true);
      },
      () => {
        if (!controller.signal.aborted) setState({ status: 'error' });
      },
    );
    return () => controller.abort();
  }, [apply]);

  // 분석이 끝날 때까지 모델 상태만 다시 불러온다(고치던 칸은 그대로)
  const analyzing =
    state.status === 'ready' &&
    (state.settings.model?.analysisStatus === 'QUEUED' ||
      state.settings.model?.analysisStatus === 'RUNNING');
  useEffect(() => {
    if (!analyzing) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      load(controller.signal, false);
    }, POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [analyzing, load]);

  const run = async (
    kind: NonNullable<typeof busy>,
    work: () => Promise<{ settings: DemoSettings; text: string }>,
    failure: (error: unknown) => string,
    resetForm = false,
  ) => {
    if (busy) return;
    setBusy(kind);
    setNotice(null);
    try {
      const { settings, text } = await work();
      apply(settings, resetForm);
      setNotice({ tone: 'success', text });
    } catch (error) {
      setNotice({ tone: 'error', text: failure(error) });
    } finally {
      setBusy(null);
    }
  };

  const save = () => {
    if (!form) return;
    const found = validateDemoForm(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    void run(
      'save',
      async () => ({
        settings: await updateDemoSettings({
          subjectKo: form.subjectKo.trim(),
          delaySeconds: Number(form.delaySeconds),
          customerEmails: emailsOf(form.emails),
        }),
        text: '설정을 저장했어요.',
      }),
      saveFailure,
      true,
    );
  };

  const toggle = (enabled: boolean) =>
    run(
      'toggle',
      async () => ({
        settings: await updateDemoSettings({ enabled }),
        text: enabled
          ? '마스터 모드를 켰어요. 지정한 고객의 말로 만들기가 이 모델로 끝나요.'
          : '마스터 모드를 껐어요. 말로 만들기가 평소대로 돌아가요.',
      }),
      saveFailure,
    );

  // 마스터 모드 켜짐 · 시연 준비와 상관없이 바꾼다(서버도 이 값만 보내면 준비를 묻지 않는다)
  const toggleDfm = (dfmCheckEnabled: boolean) =>
    run(
      'dfm',
      async () => {
        const settings = await updateDemoSettings({ dfmCheckEnabled });
        // 같은 탭 위쪽의 'DFM 검증 꺼짐' 배너가 바로 다시 읽게 한다
        globalThis.dispatchEvent(new Event(DFM_CHECK_CHANGED));
        return {
          settings,
          text: dfmCheckEnabled
            ? 'DFM 검증을 켰어요. 새로 계산하는 견적부터 제작 검사 결과(통과 · 경고 · 실패)를 그대로 보여요.'
            : 'DFM 검증을 껐어요. 새로 계산하는 견적은 제작 검사가 모두 통과로 보여요.',
        };
      },
      saveFailure,
    );
  // 끄기는 모든 고객에 바로 적용되므로 한 번 묻는다. 켜기는 바로 한다
  const [confirmDfmOff, setConfirmDfmOff] = useState(false);

  const reanalyze = () =>
    void run(
      'reanalyze',
      async () => ({
        settings: await reanalyzeDemoModel(),
        text: '다시 분석을 요청했어요. 끝나면 자동으로 쓸 수 있어요.',
      }),
      () => '다시 분석을 요청하지 못했어요. 다시 시도해주세요.',
    );

  const upload = (file: File) => {
    const problem = modelFileProblem(file);
    if (problem) {
      setNotice({ tone: 'error', text: problem });
      return;
    }
    void run(
      'upload',
      async () => {
        const target = await requestDemoModelUpload(file.size);
        await putToStorage(target, file);
        return {
          settings: await completeDemoModel(target.uploadKey, file.name),
          text: '모델을 올렸어요. 분석이 끝나면 마스터 모드를 다시 켜주세요.',
        };
      },
      uploadFailure,
    );
  };

  const settings = state.status === 'ready' ? state.settings : null;
  const outdated = settings?.blockers.includes('ANALYSIS_OUTDATED') ?? false;
  const field = (key: keyof DemoForm) => ({
    value: form?.[key] ?? '',
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => setForm((prev) => prev && { ...prev, [key]: event.target.value }),
  });

  return (
    <>
      <PageHeader
        title="마스터 모드"
        actions={
          settings && (
            <ModeSwitch
              label="마스터 모드"
              on={settings.enabled}
              busy={busy === 'toggle'}
              // 켜기는 막는 까닭이 없을 때만. 끄기는 언제나 된다
              disabled={
                busy !== null ||
                (!settings.enabled && settings.blockers.length > 0)
              }
              onChange={(next) => void toggle(next)}
            />
          )
        }
      />
      <div className="grid max-w-3xl gap-6 p-4 md:p-8">
        {notice?.tone === 'error' && (
          <p
            role="alert"
            className="rounded-field bg-danger-bg px-4 py-3 text-label text-danger"
          >
            {notice.text}
          </p>
        )}
        {notice?.tone === 'success' && (
          <output className="block rounded-field bg-success-bg px-4 py-3 text-label text-success">
            {notice.text}
          </output>
        )}
        {state.status === 'loading' && (
          <output className="block py-10 text-center text-muted-foreground">
            설정을 불러오는 중이에요.
          </output>
        )}
        {state.status === 'error' && (
          <div role="alert" className="grid justify-items-center gap-4 py-10">
            <p>설정을 불러오지 못했어요.</p>
            <Button
              variant="primary"
              onClick={() => {
                load();
              }}
            >
              다시 시도
            </Button>
          </div>
        )}
        {settings && (
          <>
            {settings.blockers.length > 0 && (
              // 켜져 있는데 준비가 깨지면(배포로 분석기 버전이 바뀌는 등) 고객 요청이 평소대로 만들어지므로 빨갛게 알린다
              <div
                role={settings.enabled ? 'alert' : undefined}
                className={
                  settings.enabled
                    ? 'grid gap-1 rounded-field bg-danger-bg px-4 py-3 text-label text-danger'
                    : 'grid gap-1 rounded-field bg-warning-bg px-4 py-3 text-label text-warning'
                }
              >
                {settings.enabled && (
                  <p className="font-semibold">
                    켜져 있지만 아래를 해결할 때까지 말로 만들기는 평소대로
                    만들어요.
                  </p>
                )}
                <ul className="grid gap-1">
                  {settings.blockers.map((blocker) => (
                    <li key={blocker}>{BLOCKER_TEXT[blocker]}</li>
                  ))}
                </ul>
              </div>
            )}

            <section aria-labelledby="dfm-check" className={SECTION}>
              <div className="flex flex-wrap items-center gap-3">
                <h2 id="dfm-check" className="text-title font-semibold">
                  DFM 검증
                </h2>
                {!settings.dfmCheckEnabled && (
                  <Badge tone="warning">검사 생략 중</Badge>
                )}
                <div className="ml-auto">
                  <ModeSwitch
                    label="DFM 검증"
                    on={settings.dfmCheckEnabled}
                    busy={busy === 'dfm'}
                    disabled={busy !== null}
                    onChange={(next) =>
                      next ? void toggleDfm(true) : setConfirmDfmOff(true)
                    }
                  />
                </div>
              </div>
              <p className="text-label">
                {settings.dfmCheckEnabled
                  ? '켜져 있어요. 견적의 제작 검사(장비 크기 · 메시 · 벽 두께 · 돌출부 · 빈 공간 · 오버행)를 형상 분석대로 판정해 통과 · 경고 · 실패와 안내를 보여요.'
                  : '꺼져 있어요. 모든 고객의 새 견적에서 제작 검사 6개가 통과로 보이고 경고 · 안내 · 제작 검사 실패 검토가 생기지 않아요.'}
              </p>
              <p className="text-caption text-muted-foreground">
                마스터 모드 켜짐과 따로 동작해요. 이미 계산한 견적은 그대로이고,
                바꾼 뒤 새로 계산하는 견적부터 적용돼요. 끈 상태에서도 부피 ·
                크기를 재지 못해 금액을 낼 수 없는 품목은 운영자 확인으로 가요.
              </p>
            </section>

            <section aria-labelledby="demo-model" className={SECTION}>
              <div className="flex flex-wrap items-center gap-3">
                <h2 id="demo-model" className="text-title font-semibold">
                  시연 모델
                </h2>
                {outdated ? (
                  <Badge tone="warning">다시 분석 필요</Badge>
                ) : (
                  settings.model?.analysisStatus && (
                    <Badge
                      tone={
                        ANALYSIS[settings.model.analysisStatus]?.tone ??
                        'neutral'
                      }
                    >
                      {ANALYSIS[settings.model.analysisStatus]?.text}
                    </Badge>
                  )
                )}
                {(outdated ||
                  settings.blockers.includes('ANALYSIS_FAILED')) && (
                  <Button
                    size="sm"
                    variant="soft"
                    loading={busy === 'reanalyze'}
                    loadingText="요청 중"
                    disabled={busy !== null}
                    onClick={reanalyze}
                  >
                    다시 분석
                  </Button>
                )}
                <Button
                  className="ml-auto"
                  size="sm"
                  loading={busy === 'upload'}
                  loadingText="올리는 중"
                  disabled={busy !== null}
                  onClick={() => fileInput.current?.click()}
                >
                  {settings.model ? 'STL 바꾸기' : 'STL 올리기'}
                </Button>
              </div>
              {settings.model ? (
                <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-label">
                  <dt className="text-muted-foreground">파일</dt>
                  <dd className="break-all">{settings.model.fileName}</dd>
                  <dt className="text-muted-foreground">크기</dt>
                  <dd className="tabular-nums">
                    {settings.model.bboxMm.x} × {settings.model.bboxMm.y} ×{' '}
                    {settings.model.bboxMm.z} mm
                  </dd>
                  <dt className="text-muted-foreground">삼각형</dt>
                  <dd className="tabular-nums">
                    {settings.model.triangleCount.toLocaleString('ko-KR')}개
                  </dd>
                </dl>
              ) : (
                <p className="text-label text-muted-foreground">
                  아직 올린 모델이 없어요.
                </p>
              )}
              <p className="text-caption text-muted-foreground">
                mm 단위 STL(50MB 이하, 가장 긴 변 5~200mm). 올리면 형상 분석을
                미리 돌리고, 분석이 끝날 때까지 마스터 모드는 꺼져요. 시연
                결과로 만든 견적은 모델 판정으로는 운영자 확인을 받지 않아요.
              </p>
            </section>

            <section aria-labelledby="demo-content" className={SECTION}>
              <h2 id="demo-content" className="text-title font-semibold">
                보일 내용
              </h2>
              <Field
                label="보일 이름"
                description="'이렇게 만들게요' 요약 · 결과 카드 · 미리보기 위 이름 · 파일 이름에 같이 써요. 예: 자동차"
                error={errors.subjectKo}
              >
                <Input maxLength={40} {...field('subjectKo')} />
              </Field>
              <Field
                label="결과를 띄울 때까지 (초)"
                description={`'이대로 만들기'를 누른 뒤 이만큼 지나면 결과가 나와요. ${DEMO_DELAY_RANGE.min}~${DEMO_DELAY_RANGE.max}초. 화면의 예상 시간 안내는 그대로예요.`}
                error={errors.delaySeconds}
              >
                <Input
                  inputMode="numeric"
                  className="max-w-40"
                  {...field('delaySeconds')}
                />
              </Field>
              <Field
                label="시연할 고객 이메일"
                description="한 줄에 하나. 이 고객 계정의 말로 만들기만 시연 모델로 끝나요."
                error={errors.emails}
              >
                <Textarea rows={3} {...field('emails')} />
              </Field>
              <div>
                <Button
                  loading={busy === 'save'}
                  loadingText="저장 중"
                  disabled={busy !== null}
                  onClick={save}
                >
                  저장
                </Button>
              </div>
            </section>
          </>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept=".stl,model/stl"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = ''; // 같은 파일을 다시 골라도 onChange가 오게
          if (file) upload(file);
        }}
      />
      <Dialog
        open={confirmDfmOff}
        onOpenChange={(next) => {
          if (busy !== 'dfm') setConfirmDfmOff(next);
        }}
      >
        <DialogContent size="confirm">
          <DialogHeader showCloseButton={false}>
            <DialogTitle>DFM 검증을 끌까요?</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogDescription asChild>
              <ul className="grid list-disc gap-1 pl-5 text-label text-pretty">
                <li>
                  모든 고객의 새 견적에서 제작 검사 6개가 통과로 보이고, 경고 ·
                  동의 · 제작 검사 실패 검토가 생기지 않아요.
                </li>
                <li>프린터보다 큰 품목도 운영자 확인 없이 견적이 나가요.</li>
                <li>
                  꺼져 있는 동안 백오피스 모든 화면 위에 알림이 보여요. 시연이
                  끝나면 다시 켜 주세요.
                </li>
              </ul>
            </DialogDescription>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="quiet" disabled={busy === 'dfm'}>
                취소
              </Button>
            </DialogClose>
            <Button
              variant="quiet-danger"
              loading={busy === 'dfm'}
              loadingText="끄는 중"
              onClick={async () => {
                await toggleDfm(false);
                setConfirmDfmOff(false);
              }}
            >
              끄기
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 스위치 옆 글자: 바꾸는 동안은 바뀌는 쪽을, 아니면 지금 상태를 보인다 */
function switchLabel(on: boolean, busy: boolean) {
  if (busy) return on ? '끄는 중' : '켜는 중';
  return on ? '켜짐' : '꺼짐';
}

/** 켜기 · 끄기 스위치(마스터 모드 · DFM 검증). 지금 상태를 글자(켜짐 · 꺼짐)로도 보인다 */
function ModeSwitch({
  label,
  on,
  busy,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  on: boolean;
  busy: boolean;
  disabled: boolean;
  onChange: (next: boolean) => void;
}>) {
  return (
    <label className="inline-flex items-center gap-3 text-label font-semibold">
      <span className={on ? 'text-primary' : 'text-muted-foreground'}>
        {switchLabel(on, busy)}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!on)}
        className={cn(
          // 보이는 높이 28px, 누르는 영역은 위아래로 넓혀 44px (docs/ui-rules.md 2.4)
          'relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors after:absolute after:inset-x-0 after:-inset-y-2 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50',
          on ? 'bg-primary' : 'bg-input',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'size-6 rounded-full bg-background shadow-sm transition-transform',
            on ? 'translate-x-5' : 'translate-x-0',
          )}
        />
      </button>
    </label>
  );
}
