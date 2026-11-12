'use client';

import { Fragment, useEffect, useState } from 'react';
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
            <table className="w-full table-fixed border-collapse text-left text-label">
              <caption className="sr-only">운영자 수정 전후 비교</caption>
              <thead>
                <tr>
                  {['항목', '변경 전', '변경 후'].map((label) => (
                    <th
                      key={label}
                      scope="col"
                      className="border-b border-primary/40 px-2 py-2 font-semibold"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {state.changes.map((change, index) => {
                  const group = change.label.match(/^품목 \d+/)?.[0];
                  const previousGroup =
                    state.changes[index - 1]?.label.match(/^품목 \d+/)?.[0];
                  return (
                    <Fragment key={change.label}>
                      {group && group !== previousGroup && (
                        <tr>
                          <td
                            colSpan={3}
                            className="border-b border-border px-2 pt-4 pb-2 font-semibold"
                          >
                            {group}
                          </td>
                        </tr>
                      )}
                      <tr>
                        <th
                          scope="row"
                          className="border-b border-border px-2 py-2 font-normal break-words"
                        >
                          {change.label.replace(/^품목 \d+(?: · )?/, '') ||
                            '품목'}
                        </th>
                        <td className="border-b border-border px-2 py-2 break-words text-muted-foreground">
                          <s>{change.before}</s>
                        </td>
                        <td className="border-b border-border px-2 py-2 font-semibold break-words">
                          {change.after}
                        </td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
