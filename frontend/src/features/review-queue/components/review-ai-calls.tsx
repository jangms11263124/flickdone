import { Badge } from '@/components/ui/badge';
import { formatKstDateTime } from '@/lib/format';
import type { ReviewTaskDetail } from '../types';
import { aiCallKindLabel } from '../utils/review-labels';
import { DetailValue } from './review-detail-value';

type AiCall = ReviewTaskDetail['aiCalls'][number];

/** 이 견적의 AI 호출 기록(운영자용). 응답 원문은 접어 두고, 텍스트로만 보여 HTML이 실행되지 않게 한다 */
export function ReviewAiCalls({
  calls,
}: {
  calls: ReviewTaskDetail['aiCalls'];
}) {
  return (
    <section
      aria-label="AI 호출 기록"
      className="grid gap-3 border-t border-border pt-5"
    >
      <h3 className="text-body font-bold">AI 호출 기록 · {calls.length}건</h3>
      {calls.length === 0 ? (
        <p className="text-label text-muted-foreground">
          이 견적에는 AI 호출 기록이 없어요.
        </p>
      ) : (
        <ul className="grid gap-3">
          {calls.map((call, index) => (
            <AiCallRow key={`${call.createdAt}-${index}`} call={call} />
          ))}
        </ul>
      )}
    </section>
  );
}

function AiCallRow({ call }: { call: AiCall }) {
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

function SchemaBadge({ valid }: { valid: boolean | null }) {
  if (valid === null) return <Badge icon={null}>형식 검사 없음</Badge>;
  return valid ? (
    <Badge tone="success">형식 통과</Badge>
  ) : (
    <Badge tone="danger">형식 불일치</Badge>
  );
}
