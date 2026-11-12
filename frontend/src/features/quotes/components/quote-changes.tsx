'use client';

import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  fetchQuoteRevision,
  type CatalogNames,
  type QuoteSheet,
} from '../api/quote-sheet-api';
import { quoteChanges, type QuoteChange } from '../utils/quote-changes';

type ChangesState =
  | { kind: 'hidden' }
  | { kind: 'failed' }
  | { kind: 'ready'; reason: string | null; changes: QuoteChange[] };

export function QuoteChanges({
  quote,
  names,
}: Readonly<{ quote: QuoteSheet; names: CatalogNames | null }>) {
  const [state, setState] = useState<ChangesState>({ kind: 'hidden' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (quote.revisionNo <= 1) return;
    const controller = new AbortController();
    let operator = false;
    const load = async () => {
      const current = await fetchQuoteRevision(
        quote.quoteNo,
        quote.revisionNo,
        controller.signal,
      );
      if (current.createdByType !== 'OPERATOR' || controller.signal.aborted)
        return;
      operator = true;
      const previous = await fetchQuoteRevision(
        quote.quoteNo,
        quote.revisionNo - 1,
        controller.signal,
      );
      if (!controller.signal.aborted)
        setState({
          kind: 'ready',
          reason: current.changeReason,
          changes: quoteChanges(previous, current, names),
        });
    };
    void load().catch(() => {
      if (operator && !controller.signal.aborted) setState({ kind: 'failed' });
    });
    return () => controller.abort();
  }, [quote.quoteNo, quote.revisionNo, names, attempt]);
  if (state.kind === 'hidden') return null;
  return (
    <section
      aria-label="운영자가 바꾼 내용"
      className="grid gap-3 rounded-card border border-primary bg-accent p-4"
    >
      <h2 className="flex items-center gap-2 text-title font-semibold">
        운영자가 바꾼 내용{' '}
        <Badge tone="info" icon={null}>
          변경됨
        </Badge>
      </h2>
      {state.kind === 'failed' ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-label">
            변경 내역을 불러오지 못했어요.
          </p>
          <Button size="sm" onClick={() => setAttempt((value) => value + 1)}>
            다시 불러오기
          </Button>
        </div>
      ) : (
        <>
          {state.reason && (
            <p className="text-label">조정 사유 · {state.reason}</p>
          )}
          {state.changes.length === 0 ? (
            <p className="text-label">제작 조건과 금액을 확인했어요.</p>
          ) : (
            <dl className="grid gap-3">
              {state.changes.map((change) => (
                <div
                  key={change.label}
                  className="grid gap-1 text-label sm:grid-cols-[14rem_minmax(0,1fr)] sm:gap-3"
                >
                  <dt className="font-semibold">{change.label}</dt>
                  <dd className="flex flex-wrap items-center gap-x-2">
                    <span className="text-muted-foreground">
                      변경 전 <s>{change.before}</s>
                    </span>
                    <span aria-hidden="true">→</span>
                    <strong>변경 후 {change.after}</strong>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
    </section>
  );
}
