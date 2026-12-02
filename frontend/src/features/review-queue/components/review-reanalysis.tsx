'use client';

import { describeMeasurements } from '@/features/files/utils/measurements';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useReviewReanalysis } from '../hooks/use-review-reanalysis';
import type { ReviewQueueSource, ReviewTaskDetail } from '../types';
import {
  analysisFailureLabel,
  analysisStatusLabel,
  analysisStatusTone,
} from '../utils/review-labels';
import { DetailValue } from './review-detail-value';

type Item = ReviewTaskDetail['items'][number];

/** 측정값 제목. 계산에 쓸 수 있는 값이면 분석 중·실패일 때 기존 값임을 밝힌다 */
function measurementTitle(
  computable: boolean | undefined,
  previous: boolean,
): string {
  if (!computable) return '참고용 측정값';
  return previous ? '기존 유효 측정값' : '유효 측정값';
}

export function ReviewReanalysis({
  file,
  snapshot,
  reanalyze,
  refresh,
}: Readonly<{
  file: Item['file'];
  snapshot: Item['analysis'];
  reanalyze: NonNullable<ReviewQueueSource['reanalyze']>;
  refresh: () => void;
}>) {
  const {
    result,
    checking,
    sending,
    requestError,
    readError,
    start,
    checkAgain,
  } = useReviewReanalysis(file.fileId, reanalyze, refresh);
  const status = result ? result.status : snapshot?.status;
  const failure = result ? result.failureReason : snapshot?.failureReason;
  const error =
    status === snapshot?.status && failure === snapshot?.failureReason
      ? snapshot?.error
      : null;
  const { size, volume, surfaceArea } = describeMeasurements(result);
  const active = status === 'QUEUED' || status === 'RUNNING';

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <output className="flex flex-wrap items-center gap-2 text-label">
          {status ? (
            <Badge tone={analysisStatusTone(status)}>
              {analysisStatusLabel(status)}
            </Badge>
          ) : (
            <span className="text-muted-foreground">
              {checking ? '분석 상태 확인 중' : '분석 기록이 없어요.'}
            </span>
          )}
          {failure && <span>{analysisFailureLabel(failure)}</span>}
        </output>
        {readError && !readError.blocked ? (
          <Button size="sm" onClick={checkAgain}>
            분석 상태 다시 확인
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={
              checking || active || Boolean(requestError?.blocked || readError)
            }
            loading={sending}
            loadingText="요청 중"
            onClick={() => void start()}
          >
            다시 분석
          </Button>
        )}
      </div>
      {requestError && (
        <p role="alert" className="text-label text-danger">
          {requestError.message}
        </p>
      )}
      {readError && (
        <p role="alert" className="text-label text-danger">
          {readError.message}
        </p>
      )}
      {error && (
        <p className="rounded-field bg-danger-bg p-3 text-label whitespace-pre-wrap text-danger wrap-anywhere">
          {error}
        </p>
      )}
      {(size || volume || surfaceArea) && (
        <div className="grid gap-2 text-label">
          <p className="font-semibold">
            {measurementTitle(
              result?.computable,
              active || status === 'FAILED',
            )}
          </p>
          <dl className="grid gap-2">
            {size && <DetailValue label="크기 (mm)">{size}</DetailValue>}
            {volume && <DetailValue label="부피">{volume}</DetailValue>}
            {surfaceArea && (
              <DetailValue label="표면적">{surfaceArea}</DetailValue>
            )}
          </dl>
        </div>
      )}
      <p className="text-caption text-muted-foreground">
        재분석 결과를 견적에 반영하려면 검토 조정을 진행해주세요.
        {file.unit === 'INCH' &&
          ' mm 출력용 파일이 준비됐는지는 조정할 때 확인할 수 있어요.'}
      </p>
    </>
  );
}
