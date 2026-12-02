import type { ReactNode } from 'react';
import { DfmBadge, DfmCheckBadge } from '@/components/status/status-badge';
import { Money, Quantity } from '@/components/ui/amount';
import { Badge } from '@/components/ui/badge';
import { ModelFileDownload } from '@/features/files/components/model-file-download';
import { operatorDfmRuleName } from '@/features/quotes/utils/quote-sheet';
import type { ReviewQueueSource, ReviewTaskDetail } from '../types';
import {
  analysisFailureLabel,
  analysisStatusLabel,
  analysisStatusTone,
  excludedWallText,
  fileStatusLabel,
  formatFactor,
  formatPercent,
  formatRatio,
  itemBlocks,
  meshErrorLines,
  operatorMeasureText,
  orientationLabel,
  pricingSourceLabel,
} from '../utils/review-labels';
import { DetailValue, OptionalMoney } from './review-detail-value';
import { ReviewDisclosure } from './review-disclosure';
import { ReviewModelPreview } from './review-model-preview';
import { ReviewReanalysis } from './review-reanalysis';

type Item = ReviewTaskDetail['items'][number];

/**
 * 검토 품목 하나. 운영자 화면이라 원가·마진·RAG 계수까지 보인다(고객 응답에는 없는 값).
 * 값이 없는 칸은 0과 구분해 '없음'·'미확정'으로 적는다.
 */
export function ReviewItemCard({
  item,
  reanalyze,
  refresh,
  wallUncertain = false,
}: Readonly<{
  item: Item;
  reanalyze?: ReviewQueueSource['reanalyze'];
  refresh: () => void;
  /** 이 품목이 '벽 두께 판정 불확실(MIN_WALL_UNCERTAIN)' 사유로 검토에 왔는지 (S15P31D110-427) */
  wallUncertain?: boolean;
}>) {
  const blocks = itemBlocks(item);
  const warnCount = item.dfm.checks.filter(
    ({ verdict }) => verdict === 'WARN',
  ).length;
  return (
    <li
      aria-label={`품목 ${item.itemNo}`}
      className="grid gap-4 rounded-field border border-border p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-label">
        <span className="font-semibold">품목 {item.itemNo}</span>
        <span className="flex flex-wrap items-center gap-1.5">
          {blocks.includes('NO_PRICE') && (
            <Badge tone="warning">가격 없음</Badge>
          )}
          <DfmBadge
            verdict={item.dfm.verdict}
            audience="operator"
            warnCount={warnCount}
          />
        </span>
      </div>
      <ItemFile item={item} />
      {reanalyze && !item.file.deleted && item.file.status !== 'UPLOADING' ? (
        <Part title="형상 분석">
          <ReviewReanalysis
            file={item.file}
            snapshot={item.analysis}
            reanalyze={reanalyze}
            refresh={refresh}
          />
        </Part>
      ) : (
        <ItemAnalysis analysis={item.analysis} />
      )}
      <ItemOptions item={item} />
      <ItemPrice item={item} />
      <ItemDfm
        checks={item.dfm.checks}
        verdict={item.dfm.verdict}
        wallExcluded={item.wallExcludedObservation}
        meshErrors={item.meshErrors}
        wallUncertain={wallUncertain}
        previewable={!item.file.deleted && item.file.status !== 'INVALID'}
      />
      <ItemRag matches={item.ragMatches} />
    </li>
  );
}

function Part({
  title,
  children,
}: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section
      aria-label={title}
      className="grid gap-2 border-t border-border pt-3"
    >
      <h4 className="text-label font-semibold">{title}</h4>
      {children}
    </section>
  );
}

function ItemFile({ item }: Readonly<{ item: Item }>) {
  const { file } = item;
  return (
    <section aria-label="파일" className="grid gap-2">
      {/* 파일 이름 옆 받기 아이콘. 삭제되지 않았으면 사용할 수 없는 파일도 받아서 까닭을 볼 수 있다 (5차 QA 24번) */}
      <div className="flex items-center gap-1">
        <p className="min-w-0 font-mono text-label wrap-anywhere">
          {file.name ?? '파일명 없음'}
        </p>
        {!file.deleted && (
          <ModelFileDownload
            fileId={file.fileId}
            name={file.name ?? `품목 ${item.itemNo} 모델`}
            alertAlign="start"
          />
        )}
      </div>
      <dl className="grid gap-2 text-label">
        <DetailValue label="단위">{file.unit}</DetailValue>
        <DetailValue label="파일 상태">
          {fileStatusLabel(file.status)}
        </DetailValue>
      </dl>
      {!file.deleted && file.status !== 'INVALID' && (
        <ReviewModelPreview
          key={file.fileId}
          file={file}
          itemNo={item.itemNo}
          wallExcluded={item.wallExcludedObservation}
        />
      )}
      {file.deleted && (
        <p className="text-label text-danger">
          원본 파일이 삭제돼 승인·조정할 수 없어요. 반려만 할 수 있어요.
        </p>
      )}
      {!file.deleted && file.status === 'INVALID' && (
        <p className="text-label text-danger">
          사용할 수 없는 파일이라 승인·조정할 수 없어요. 반려만 할 수 있어요.
        </p>
      )}
    </section>
  );
}

function ItemAnalysis({ analysis }: Readonly<{ analysis: Item['analysis'] }>) {
  if (analysis === null)
    return (
      <Part title="형상 분석">
        <p className="text-label text-muted-foreground">분석 기록이 없어요.</p>
      </Part>
    );
  return (
    <Part title="형상 분석">
      <p className="flex flex-wrap items-center gap-2 text-label">
        <Badge tone={analysisStatusTone(analysis.status)}>
          {analysisStatusLabel(analysis.status)}
        </Badge>
        {analysis.failureReason && (
          <span>{analysisFailureLabel(analysis.failureReason)}</span>
        )}
      </p>
      {analysis.error && (
        <p className="rounded-field bg-danger-bg p-3 text-label whitespace-pre-wrap text-danger wrap-anywhere">
          {analysis.error}
        </p>
      )}
    </Part>
  );
}

function ItemOptions({ item }: Readonly<{ item: Item }>) {
  const { options } = item;
  return (
    <Part title="제작 조건">
      <dl className="grid gap-2 text-label">
        <DetailValue label="재질">
          {options.materialCode ?? '미확정'}
        </DetailValue>
        <DetailValue label="레이어 두께">
          {options.layerHeightMm === null
            ? '미확정'
            : `${options.layerHeightMm}mm`}
        </DetailValue>
        <DetailValue label="수량">
          {options.quantity === null ? (
            '미확정'
          ) : (
            <Quantity value={options.quantity} />
          )}
        </DetailValue>
        <DetailValue label="후공정">
          {options.finishCodes.length > 0
            ? options.finishCodes.join(', ')
            : '없음'}
        </DetailValue>
        <DetailValue label="출력 방향">
          {options.orientation === null
            ? '미확정'
            : orientationLabel(options.orientation)}
        </DetailValue>
        {item.requestedMaterialText && (
          <DetailValue label="요청 재질">
            {item.requestedMaterialText}
          </DetailValue>
        )}
        {item.requestedFinishText && (
          <DetailValue label="요청 후공정">
            {item.requestedFinishText}
          </DetailValue>
        )}
      </dl>
    </Part>
  );
}

function ItemPrice({ item }: Readonly<{ item: Item }>) {
  const { price } = item;
  const lead =
    item.leadTimeBusinessDays === null
      ? '미정'
      : `${item.leadTimeBusinessDays}영업일`;
  if (price === null)
    return (
      <Part title="단가·원가">
        <p className="rounded-field bg-warning-bg p-3 text-label text-warning">
          {item.calcStatus === 'NOT_COMPUTED'
            ? '자동으로 가격을 계산하지 못한 품목이에요.'
            : '가격이 없는 품목이에요.'}{' '}
          승인할 수 없고, 품목 조정에서 가격을 확정해야 해요.
        </p>
        <dl className="grid gap-2 text-label">
          <DetailValue label="품목 합계">검토 후 확정</DetailValue>
          <DetailValue label="납기">{lead}</DetailValue>
        </dl>
      </Part>
    );
  const manual = item.pricingSource === 'MANUAL';
  return (
    <Part title="단가·원가">
      <dl className="grid gap-2 text-label">
        <DetailValue label="가격 출처">
          {item.pricingSource ? pricingSourceLabel(item.pricingSource) : '미정'}
        </DetailValue>
        <DetailValue label="개당 단가">
          <Money amount={price.unitPrice} />
        </DetailValue>
        <DetailValue label="수량 할인">
          {price.quantityDiscountRate === null
            ? '없음'
            : formatFactor(price.quantityDiscountRate)}
        </DetailValue>
        <DetailValue label="품목 고정비">
          <OptionalMoney amount={price.lineFixedCost} />
        </DetailValue>
        <DetailValue label="품목 합계">
          <span className="font-bold">
            <Money amount={price.lineTotal} />
          </span>
        </DetailValue>
        <DetailValue label="납기">{lead}</DetailValue>
      </dl>
      {/* 원가·마진은 접어 두되, 판단에 쓰는 원가와 마진율은 접힌 줄에서도 읽힌다 */}
      <ReviewDisclosure
        title="원가·마진 (운영자용)"
        hint={costHint(manual, price)}
      >
        <div className="grid gap-2 rounded-field bg-secondary p-3 text-label">
          {manual && (
            <p className="text-muted-foreground">
              수동 단가라 원가 항목은 계산하지 않았어요.
            </p>
          )}
          <dl className="grid gap-2">
            <DetailValue label="재료비">
              <OptionalMoney amount={price.materialCost} />
            </DetailValue>
            <DetailValue label="장비비">
              <OptionalMoney amount={price.machineCost} />
            </DetailValue>
            <DetailValue label="후공정비">
              <OptionalMoney amount={price.finishCost} />
            </DetailValue>
            <DetailValue label="RAG 시간 계수">
              {price.ragTimeFactor === null
                ? '없음'
                : formatFactor(price.ragTimeFactor)}
            </DetailValue>
            <DetailValue label="RAG 재료 계수">
              {price.ragMaterialFactor === null
                ? '없음'
                : formatFactor(price.ragMaterialFactor)}
            </DetailValue>
            <DetailValue label="원가">
              <OptionalMoney amount={price.cost} />
            </DetailValue>
            <DetailValue label="마진율">
              {price.marginRate === null
                ? '없음'
                : formatPercent(price.marginRate)}
            </DetailValue>
            <DetailValue label="마진">
              <OptionalMoney amount={price.margin} />
            </DetailValue>
          </dl>
        </div>
      </ReviewDisclosure>
    </Part>
  );
}

/** 원가·마진 접힌 줄 요약. 수동 단가면 원가 항목이 없고, 원가·마진율이 모두 있어야 값을 보인다 */
function costHint(manual: boolean, price: NonNullable<Item['price']>) {
  if (manual) return '수동 단가 · 원가 항목 없음';
  if (price.cost === null || price.marginRate === null) return undefined;
  return (
    <>
      원가 <Money amount={price.cost} /> · 마진율{' '}
      {formatPercent(price.marginRate)}
    </>
  );
}

function ItemDfm({
  checks,
  verdict,
  wallExcluded,
  meshErrors,
  wallUncertain,
  previewable,
}: Readonly<{
  checks: Item['dfm']['checks'];
  verdict: Item['dfm']['verdict'];
  wallExcluded: Item['wallExcludedObservation'];
  /** 메시 오류 개수. MESH_ERROR 카드에 적는다 (S15P31D110-435) */
  meshErrors: Item['meshErrors'];
  wallUncertain: boolean;
  /** 3D 모델 보기가 있는 품목. 없으면 위치 안내를 빼고 값만 적는다 */
  previewable: boolean;
}>) {
  if (checks.length === 0)
    return (
      <Part title="DFM 규칙별 결과">
        <p className="text-label text-muted-foreground">
          {verdict === null
            ? '판정하지 못한 품목이라 규칙별 결과가 없어요.'
            : '규칙별 판정 기록이 없어요.'}
        </p>
      </Part>
    );
  const warnCount = checks.filter((check) => check.verdict === 'WARN').length;
  const failCount = checks.filter((check) => check.verdict === 'FAIL').length;
  // 제외 관측은 마주 보지 않는 탐침이 하나라도 있으면 기록되므로 카드에만 적는다.
  // 판정을 바꿀 수 있어 검토로 온 품목(MIN_WALL_UNCERTAIN)만 접힌 줄에 올리고 펼쳐 둔다 (S15P31D110-427)
  const excluded =
    wallExcluded && checks.some((check) => check.ruleCode === 'MIN_WALL')
      ? excludedWallText(wallExcluded.minimumMm)
      : null;
  const hint = [
    `${checks.length}개 규칙`,
    failCount > 0 ? `FAIL ${failCount}` : null,
    warnCount > 0 ? `WARN ${warnCount}` : null,
    wallUncertain ? excluded : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    // 경고·실패가 있으면 바로 읽어야 하므로 펼쳐 두고, 모두 통과면 접는다
    <ReviewDisclosure
      title="DFM 규칙별 결과"
      hint={hint}
      defaultOpen={
        wallUncertain || checks.some((check) => check.verdict !== 'PASS')
      }
    >
      <ul className="grid gap-2">
        {checks.map((check) => {
          // 규칙 이름과 측정값 단위는 05 견적서 화면과 같은 함수를 쓴다(오버행은 %, 벽 두께는 mm). 밀폐 공동만 말로 적는다
          const measure = operatorMeasureText(check);
          // 메시 오류 개수는 FAIL이고 그 분석에 기록이 있을 때만. 수리에 성공(WARN)하면 고친 메시 기준이라 0개로 '문제 없음'처럼 읽힌다 (!436 리뷰 P4)
          const meshLines =
            check.ruleCode === 'MESH_ERROR' && check.verdict === 'FAIL'
              ? meshErrorLines(meshErrors)
              : null;
          return (
            <li
              key={check.ruleCode}
              className="grid gap-1 rounded-field bg-secondary p-3 text-label"
            >
              <p className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {operatorDfmRuleName(check.ruleCode)}
                </span>
                <DfmCheckBadge verdict={check.verdict} audience="operator" />
              </p>
              <p className="font-mono text-caption text-muted-foreground wrap-anywhere">
                {check.ruleCode}
              </p>
              {measure && <p className="tabular-nums">{measure}</p>}
              {meshLines && (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 tabular-nums">
                  {meshLines.map((line) => (
                    <div key={line.label} className="contents">
                      <dt className="text-muted-foreground">{line.label}</dt>
                      <dd>{line.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {check.ruleCode === 'MIN_WALL' && excluded && (
                <div className="grid gap-0.5">
                  <p className="font-semibold tabular-nums">{excluded}</p>
                  <p className="text-caption text-muted-foreground">
                    마주 보지 않는 면까지의 거리라 판정에는 넣지 않았어요.
                    {wallUncertain &&
                      ' 이 거리를 넣으면 판정이 나빠져서 검토로 왔어요.'}
                    {previewable &&
                      ' 위치는 3D 모델 보기에서 빨간 점으로 볼 수 있어요.'}
                  </p>
                </div>
              )}
              {check.explanation && (
                <p className="whitespace-pre-wrap wrap-anywhere">
                  {check.explanation}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </ReviewDisclosure>
  );
}

function ItemRag({ matches }: Readonly<{ matches: Item['ragMatches'] }>) {
  const title = `유사 이력 근거 · ${matches.length}건`;
  if (matches.length === 0)
    return (
      <Part title={title}>
        <p className="text-label text-muted-foreground">
          참고한 유사 이력이 없어요.
        </p>
      </Part>
    );
  const excluded = matches.filter((match) => match.excluded).length;
  return (
    <ReviewDisclosure
      title={title}
      hint={excluded > 0 ? `계수 제외 ${excluded}건` : undefined}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-md border-collapse text-left text-label tabular-nums">
          <caption className="sr-only">유사 이력 근거</caption>
          <thead className="text-caption text-muted-foreground">
            <tr>
              <th scope="col" className="py-1 pr-3 font-semibold">
                순위
              </th>
              <th scope="col" className="py-1 pr-3 font-semibold">
                이력 번호
              </th>
              <th scope="col" className="py-1 pr-3 font-semibold">
                유사도
              </th>
              <th scope="col" className="py-1 pr-3 font-semibold">
                시간 비율
              </th>
              <th scope="col" className="py-1 pr-3 font-semibold">
                재료 비율
              </th>
              <th scope="col" className="py-1 font-semibold">
                계수 반영
              </th>
            </tr>
          </thead>
          <tbody>
            {matches.map((match) => (
              <tr
                key={`${match.historyNo}-${match.rank}`}
                className="border-t border-border"
              >
                <td className="py-1.5 pr-3">{match.rank}</td>
                <td className="py-1.5 pr-3 font-mono wrap-anywhere">
                  {match.historyNo}
                </td>
                <td className="py-1.5 pr-3">{formatRatio(match.similarity)}</td>
                <td className="py-1.5 pr-3">{formatRatio(match.timeRatio)}</td>
                <td className="py-1.5 pr-3">
                  {formatRatio(match.materialRatio)}
                </td>
                <td className="py-1.5">
                  {match.excluded ? (
                    <Badge tone="neutral" icon={null}>
                      제외
                    </Badge>
                  ) : (
                    '반영'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ReviewDisclosure>
  );
}
