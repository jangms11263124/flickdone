'use client';

import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useTransition,
} from 'react';
import { useRouter } from 'next/navigation';
import { LoaderCircle, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sentences } from '@/components/ui/sentences';
import { useSession } from '@/features/auth/hooks/use-session';
import { ModelDropZone } from '@/features/files/components/model-drop-zone';
import { UploadList } from '@/features/files/components/upload-list';
import { useModelUploads } from '@/features/files/hooks/use-model-uploads';
import type { LengthUnit } from '@/features/files/utils/model-file';
import { MAX_QUOTE_ITEMS, createQuote } from '../api/quotes-api';
import { useRecentQuotes } from '../hooks/use-recent-quotes';
import { createQuoteErrorMessage } from '../utils/create-quote-error-message';
import { quoteEditPath } from '../utils/quote-route';
import { QuoteSteps } from './quote-steps';
import { RecentQuotes } from './recent-quotes';

/** 파일을 올린 뒤 채우는 조건 (와이어프레임 02 빈 상태). 칸 번호는 빼고 제목만 쓴다 (docs/screens.md 5장 5번) */
const CONDITIONS = [
  { title: '재질', description: '사용 목적에 맞는 재질' },
  { title: '수량', description: '모델별 출력 수량' },
  { title: '후처리', description: '세척 · 경화 · 연마 · 도색' },
  { title: '희망 수령일', description: '실제 일정은 조건 확인 후 안내' },
];

/**
 * 02 파일 올리기 · 빈 상태 (F1-01, F1-06). 파일이 모두 올라가면 DRAFT 견적을 만들고 제작 조건으로 넘어간다.
 * 올리지 못한 파일이 있으면 멈추고, 고객이 빼거나 다시 올린 뒤 계속한다.
 * 다시 온 고객(최근 견적이 있음)에게는 제작 조건 안내 자리에 최근 견적 이어 하기를 보여 준다. 불러오는 동안은 둘 다 숨긴다
 */
export function QuoteStart() {
  const router = useRouter();
  const { status, user } = useSession();
  const recent = useRecentQuotes(
    status === 'authenticated' && user?.role === 'CUSTOMER'
      ? user.publicId
      : null,
  );
  const uploads = useModelUploads({ maxFiles: MAX_QUOTE_ITEMS });
  const [unit, setUnit] = useState<LengthUnit>('MM');
  const [creating, startCreating] = useTransition();
  const [createError, setCreateError] = useState<string | null>(null);
  // 같은 파일 묶음으로 견적을 두 번 만들지 않는다
  const requestedFor = useRef<string | null>(null);

  const { busy, problemCount, fileIds } = uploads;
  const ready = !busy && problemCount === 0 && fileIds.length > 0;
  const batchKey = fileIds.join(',');

  const create = (ids: string[]) =>
    startCreating(async () => {
      try {
        const quote = await createQuote({
          items: ids.map((fileId) => ({ fileId })),
        });
        router.push(quoteEditPath(quote.quoteNo));
      } catch (error) {
        setCreateError(createQuoteErrorMessage(error));
      }
    });

  // 파일 묶음이 바뀌었을 때만 부르고, 부를 때는 최신 fileIds를 쓴다
  const createForBatch = useEffectEvent(() => create(fileIds));
  useEffect(() => {
    if (!ready || requestedFor.current === batchKey) return;
    requestedFor.current = batchKey;
    createForBatch();
  }, [ready, batchKey]);

  const locked = creating;
  const addFiles = (files: File[]) => {
    setCreateError(null);
    uploads.add(files, unit);
  };
  const removeFile = (key: string) => {
    setCreateError(null);
    uploads.remove([key]);
  };

  return (
    <div className="grid gap-8 py-8 md:py-12">
      {/* 와이어프레임 02 빈 화면: 넓은 화면은 단계 표시를 제목 오른쪽, 좁으면 위. 읽는 순서는 단계 표시 → 본문 (14 접근성 규칙 1) */}
      <div className="flex flex-col gap-3 xl:flex-row-reverse xl:items-center xl:justify-between xl:gap-8">
        <QuoteSteps current="upload" className="py-0" />
        <h1 className="text-page">당신의 아이디어를, 실물로 만드는 첫 단계.</h1>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section
          aria-labelledby="preview-title"
          className="grid content-start gap-6 rounded-board bg-stage p-6 md:p-8"
        >
          <div className="grid gap-1">
            <p className="text-caption text-muted-foreground">미리보기</p>
            <h2 id="preview-title" className="text-section">
              당신의 모델이 놓일 자리.
            </h2>
            <p className="text-body text-muted-foreground">
              파일을 놓으면 모든 각도에서 확인할 수 있어요.
            </p>
          </div>

          <ModelDropZone
            unit={unit}
            onUnitChange={setUnit}
            onFiles={addFiles}
            disabled={locked}
          />

          <UploadList
            items={uploads.items}
            onRetry={uploads.retry}
            onRetryNow={uploads.retryNow}
            onRemove={removeFile}
            disabled={locked}
          />

          {/* 처음부터 있는 상태 영역이어야 화면 읽기 프로그램이 바뀐 문구를 읽는다 */}
          <p role="status" className="sr-only">
            {creating ? '견적을 만드는 중이에요' : ''}
          </p>
          <NextStep
            creating={creating}
            createError={createError}
            canSkipProblems={!busy && problemCount > 0 && fileIds.length > 0}
            problemCount={problemCount}
            onRetryCreate={() => {
              setCreateError(null);
              create(fileIds);
            }}
            onSkipProblems={uploads.removeProblems}
          />
        </section>

        {recent && recent.quotes.length > 0 && <RecentQuotes {...recent} />}
        {/* 처음 온 고객의 제작 조건 안내. 최근 견적을 불러오는 동안과 다시 온 고객에게는 숨긴다 */}
        <section
          aria-labelledby="conditions-title"
          hidden={recent?.quotes.length !== 0}
          className="grid content-start gap-6 rounded-card border border-border bg-card p-6 md:p-8"
        >
          <div className="grid gap-1">
            <h2 id="conditions-title" className="text-section">
              어떻게 제작할까요?
            </h2>
            <p className="text-body text-muted-foreground">
              파일을 올리고 만들 것을 글로 적으면, AI가 아래 조건을 채워드려요.
            </p>
          </div>

          <ul className="grid gap-3 sm:grid-cols-2">
            {CONDITIONS.map((condition) => (
              <li
                key={condition.title}
                className="grid gap-2 rounded-card border border-border p-4"
              >
                <p className="text-label font-semibold">{condition.title}</p>
                <p className="text-caption text-muted-foreground">
                  {condition.description}
                </p>
                <Badge>파일을 올린 뒤</Badge>
              </li>
            ))}
          </ul>

          <div className="grid gap-1 rounded-card bg-secondary p-4">
            <p className="text-label font-semibold">
              처음 제작해보셔도 괜찮습니다.
            </p>
            <p className="text-label text-muted-foreground">
              <Sentences text="재질이 고민된다면 ‘잘 모르겠어요’를 고르세요. 만들고 싶은 것부터 알려주시면 AI가 알맞은 조건을 골라드려요." />
            </p>
          </div>

          <p className="text-caption text-muted-foreground">
            올리기 기준: 벽 두께는 재질별 0.6 ~ 1.0mm 이상(0.4mm보다 얇으면 만들
            수 없어요), 크기는 200 × 125 × 210 mm 안, 무기 · 총기 부품처럼 만들
            수 없는 물건은 반려해요.
          </p>
        </section>
      </div>
    </div>
  );
}

type NextStepProps = {
  creating: boolean;
  createError: string | null;
  canSkipProblems: boolean;
  problemCount: number;
  onRetryCreate: () => void;
  onSkipProblems: () => void;
};

/** 파일 목록 아래 다음 할 일: 견적 만드는 중 · 만들기 실패 · 올리지 못한 파일 빼고 계속 */
function NextStep({
  creating,
  createError,
  canSkipProblems,
  problemCount,
  onRetryCreate,
  onSkipProblems,
}: Readonly<NextStepProps>) {
  if (creating) {
    // 같은 문구를 위의 상태 영역이 읽어 주므로 여기서는 숨긴다
    return (
      <p
        aria-hidden="true"
        className="flex items-center gap-2 text-label text-muted-foreground"
      >
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        견적을 만드는 중이에요
      </p>
    );
  }
  if (createError) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-danger-bg p-4"
      >
        <p className="flex items-start gap-1.5 text-label text-danger">
          <TriangleAlert
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <Sentences text={createError} />
        </p>
        <Button onClick={onRetryCreate}>다시 시도</Button>
      </div>
    );
  }
  if (canSkipProblems) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-label text-muted-foreground">
          <Sentences
            text={`올리지 못한 파일이 ${problemCount}개 있어요. 빼거나 다시 올리면 나머지 파일로 계속할 수 있어요.`}
          />
        </p>
        <Button variant="primary" onClick={onSkipProblems}>
          올린 파일로 계속
        </Button>
      </div>
    );
  }
  return null;
}
