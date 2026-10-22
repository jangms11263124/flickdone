import type { Field } from '../src/contracts.js';

export type QuestionCheck = {
  status: 'RULE_PASS' | 'INVALID' | 'PENDING';
  reasons: string[];
};

/** Conservative text rules, not a substitute for human semantic review. */
export function checkQuestion(
  text: string,
  field: Field,
  keywords: string[],
): QuestionCheck {
  const compact = (value: string) =>
    value.normalize('NFKC').replace(/\s/g, '').toLowerCase();
  const normalized = compact(text);
  const mentionsField = (clause: string) =>
    keywords.some((word) => clause.includes(compact(word)));
  const declaresField = (clause: string) =>
    keywords.some((word) =>
      ['은', '는', '이', '가'].some((particle) =>
        clause.includes(compact(word) + particle),
      ),
    ) &&
    /(?:입니다|이에요|예요)$/.test(clause) &&
    !/미정|불명|모르|확인필요|필요한|언급없|명시되지|정해지지|지원되지|지원하지|불가능/.test(
      clause,
    );
  const clauses = normalized.split(/[.!?。！？\n]+/).filter(Boolean);
  const numericValue =
    field === 'quantity'
      ? /(?:\d+(?:[,.]\d+)*|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|서른|마흔|쉰|예순|일흔|여든|아흔|백|천|만)(?:개|장|세트)/
      : field === 'layer_height_mm'
        ? /\d+(?:\.\d+)?(?:mm|밀리미터)/
        : null;
  if (
    /(?:답변|응답|질문|확인|입력)(?:은|는|이|가|을|를)?(?:더이상)?(?:필요(?:가|는)?없|불필요|하지않아도)|(?:알려|말씀해|답해)주(?:실)?필요(?:가|는)?없/.test(
      normalized,
    )
  )
    return { status: 'INVALID', reasons: ['answer_declared_unnecessary'] };
  if (
    clauses.some(
      (clause) =>
        (mentionsField(clause) || numericValue?.test(clause)) &&
        (/(?:확정|결정|설정|지정|선택|기입|입력|적용|처리|진행|제작)(?:했습니다|하였습니다|되었습니다|됐습니다|해두었습니다|해뒀습니다|하겠습니다|합니다|됩니다)|정했습니다/.test(
          clause,
        ) ||
          declaresField(clause) ||
          (numericValue?.test(clause) &&
            /(?:입니다|이에요|예요)$/.test(clause))),
    )
  )
    return { status: 'INVALID', reasons: ['value_declared_as_decided'] };
  if (!clauses.some(mentionsField))
    return { status: 'PENDING', reasons: ['field_not_explicit'] };
  // A proposed number can be a guess or a valid alternative. Rules cannot decide.
  if (numericValue?.test(normalized))
    return { status: 'PENDING', reasons: ['proposed_value_requires_review'] };
  const asksForAnswer = (clause: string) =>
    /(?:인가요|일까요|할까요|하시겠어요|하시겠습니까|원하시나요|필요한가요|가능한가요|맞나요|되나요)$/.test(
      clause,
    ) ||
    /(?:알려|입력해|선택해|확인해|정해|제공해|업로드해|첨부해)주(?:세요|십시오|시겠어요|실수있나요|실래요|시겠습니까)$/.test(
      clause,
    );
  return clauses.some(
    (clause) => mentionsField(clause) && asksForAnswer(clause),
  )
    ? { status: 'RULE_PASS', reasons: ['explicit_answer_request'] }
    : { status: 'PENDING', reasons: ['answer_request_unclear'] };
}
