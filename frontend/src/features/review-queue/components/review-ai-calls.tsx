import { Badge } from '@/components/ui/badge';
import { formatKstDateTime } from '@/lib/format';
import type { ReviewTaskDetail } from '../types';
import { aiCallKindLabel } from '../utils/review-labels';
import { DetailValue } from './review-detail-value';
import { ReviewDisclosure } from './review-disclosure';

type AiCall = ReviewTaskDetail['aiCalls'][number];

/** 이 견적의 AI 호출 기록(운영자용). 응답 원문은 접어 두고, 텍스트로만 보여 HTML이 실행되지 않게 한다 */
export function ReviewAiCalls({
  calls,
}: Readonly<{
  calls: ReviewTaskDetail['aiCalls'];
}>) {
  if (calls.length === 0)
    return (
      <section
        aria-label="AI 호출 기록"
        className="grid gap-3 border-t border-border pt-5"
      >
        <h3 className="text-body font-bold">AI 호출 기록 · 0건</h3>
        <p className="text-label text-muted-foreground">
          이 견적에는 AI 호출 기록이 없어요.
        </p>
      </section>
    );
  const problems = calls.filter(
    (call) => call.error !== null || call.schemaValid === false,
  ).length;
  return (
    // 처리 판단에 늘 필요한 정보가 아니라 접어 둔다. 오류가 있으면 접힌 줄에서 알아볼 수 있다
    <ReviewDisclosure
      level="section"
      title="AI 호출 기록"
      hint={
        problems > 0
          ? `${calls.length}건 · 확인 필요 ${problems}건`
          : `${calls.length}건`
      }
    >
      <ul className="grid gap-3">
        {calls.map((call, index) => (
          <AiCallRow key={`${call.createdAt}-${index}`} call={call} />
        ))}
      </ul>
    </ReviewDisclosure>
  );
}

function AiCallRow({ call }: Readonly<{ call: AiCall }>) {
  return (
    <li className="grid gap-2 rounded-field border border-border p-3 text-label">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold">{aiCallKindLabel(call.kind)}</span>
        <SchemaBadge valid={call.schemaValid} />
      </div>
      <p className="font-mono text-caption text-muted-foreground wrap-anywhere">
        {call.kind}
      </p>
      <dl className="grid gap-2">
        <DetailValue label="호출 일시">
          {formatKstDateTime(call.createdAt)}
        </DetailValue>
        <DetailValue label="모델">{call.model ?? '기록 없음'}</DetailValue>
        <DetailValue label="프롬프트">
          {call.promptVersion ?? '기록 없음'}
        </DetailValue>
        <DetailValue label="회차">
          {call.round === null && call.attemptNo === null
            ? '기록 없음'
            : [
                call.round === null ? null : `${call.round}라운드`,
                call.attemptNo === null ? null : `${call.attemptNo}번째 시도`,
              ]
                .filter(Boolean)
                .join(' · ')}
        </DetailValue>
        <DetailValue label="응답 시간">
          {call.latencyMs === null ? (
            '기록 없음'
          ) : (
            <span className="tabular-nums">{call.latencyMs}ms</span>
          )}
        </DetailValue>
      </dl>
      {call.error && (
        <p className="rounded-field bg-danger-bg p-3 whitespace-pre-wrap text-danger wrap-anywhere">
          {call.error}
        </p>
      )}
      {call.result && (
        <details className="rounded-field bg-secondary p-3">
          <summary className="cursor-pointer font-semibold">응답 내용</summary>
          <pre className="mt-2 max-h-64 overflow-auto font-mono text-caption whitespace-pre-wrap wrap-anywhere">
            {JSON.stringify(call.result, null, 2)}
          </pre>
        </details>
      )}
    </li>
  );
}

function SchemaBadge({ valid }: Readonly<{ valid: boolean | null }>) {
  if (valid === null) return <Badge icon={null}>형식 검사 없음</Badge>;
  return valid ? (
    <Badge tone="success">형식 통과</Badge>
  ) : (
    <Badge tone="danger">형식 불일치</Badge>
  );
}
