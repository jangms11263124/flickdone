'use client';

import { Badge } from '@/components/ui/badge';
import { Money } from '@/components/ui/amount';
import type { Policy } from '../api/masters-api';
import { percentText } from '../utils/number-input';
import { litersText } from '../utils/review-form';
import { Section, Spec } from './pricing-sections';

export type ReviewRulesDialog = 'REVIEW' | 'KEYWORDS' | 'DFM';

type Props = Readonly<{
  policy: Policy;
  canEdit: boolean;
  onEdit: (dialog: ReviewRulesDialog) => void;
}>;

/** 13 검토 조건 · DFM 기준값의 현재 값 세 묶음 (REVIEW 기준 · REVIEW 키워드 · DFM) */
export function ReviewRulesSections({ policy, canEdit, onEdit }: Props) {
  return (
    <>
      <ReviewSection
        policy={policy}
        canEdit={canEdit}
        onEdit={() => onEdit('REVIEW')}
      />
      <KeywordsSection
        policy={policy}
        canEdit={canEdit}
        onEdit={() => onEdit('KEYWORDS')}
      />
      <DfmSection
        policy={policy}
        canEdit={canEdit}
        onEdit={() => onEdit('DFM')}
      />
    </>
  );
}

type SectionProps = Readonly<{
  policy: Policy;
  canEdit: boolean;
  onEdit: () => void;
}>;

function ReviewSection({ policy, canEdit, onEdit }: SectionProps) {
  const review = policy.settings.REVIEW;
  return (
    <Section
      title="검토 조건"
      description="견적이 운영자 검토로 넘어가는 기준과 회신 목표예요."
      canEdit={canEdit}
      editLabel="검토 조건 수정"
      onEdit={onEdit}
    >
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Spec term="검토 금액 기준">
          <Money amount={review.quote_total_krw_gte} /> 이상
        </Spec>
        <Spec term="검토 수량 기준">{review.item_quantity_gte}개 이상</Spec>
        <Spec term="레진 탱크 용량">{litersText(review.resin_tank_mm3)}L</Spec>
        <Spec term="되물음 최대 횟수">
          {review.ai_clarification_max_rounds}회
        </Spec>
        <Spec term="회신 목표 시간">
          {review.reply_target_business_hours}영업시간
        </Spec>
        <Spec term="치수 허용 비율">
          ±{percentText(review.dimension_tolerance)}%
        </Spec>
      </dl>
    </Section>
  );
}

function KeywordsSection({ policy, canEdit, onEdit }: SectionProps) {
  const { keywords, prohibited_keywords: prohibited } = policy.settings.REVIEW;
  return (
    <Section
      title="주의 · 금지 키워드"
      description="고객이 쓴 글과 사양서에서 이 글자를 찾으면 주의 키워드는 운영자가 확인하고, 금지 키워드는 반려만 할 수 있어요."
      canEdit={canEdit}
      editLabel="주의 · 금지 키워드 수정"
      onEdit={onEdit}
    >
      <div className="grid gap-4">
        <KeywordList label="주의 키워드" words={keywords} />
        <KeywordList label="금지 키워드" words={prohibited} />
      </div>
    </Section>
  );
}

function KeywordList({
  label,
  words,
}: Readonly<{ label: string; words: readonly string[] }>) {
  return (
    <div>
      <h3 className="text-label text-muted-foreground">{label}</h3>
      {words.length === 0 ? (
        <p className="text-label text-muted-foreground">
          등록된 {label}가 없어요.
        </p>
      ) : (
        <ul
          aria-label={`등록된 ${label}`}
          className="mt-1 flex flex-wrap gap-1.5"
        >
          {words.map((word) => (
            <li key={word}>
              <Badge>{word}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DfmSection({ policy, canEdit, onEdit }: SectionProps) {
  const dfm = policy.settings.DFM;
  return (
    <Section
      title="DFM 기준값"
      description="올린 모델을 제작할 수 있는지 판정하는 기준이에요. 재질별 벽 두께 경고 기준은 재질 관리에 있어요."
      canEdit={canEdit}
      editLabel="DFM 기준값 수정"
      onEdit={onEdit}
    >
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Spec term="벽 두께 제작 불가 기준">{dfm.min_wall_fail_mm}mm 미만</Spec>
        <Spec term="미세 형상 경고 기준">{dfm.min_feature_warn_mm}mm 미만</Spec>
        <Spec term="오버행 경고 비율">
          {percentText(dfm.overhang_warn_ratio)}% 초과
        </Spec>
      </dl>
    </Section>
  );
}
