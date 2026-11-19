import {
  modelInterpretRequestSchema,
  modelInterpretationText,
} from './model-interpretation.schema';

describe('문장별 자연어 3D 입력 한도', () => {
  it('각각 500자인 첫 요청과 수정 요청을 받고 전체 문맥을 보존한다', () => {
    const previous = '가'.repeat(500);
    const text = '나'.repeat(500);
    const command = modelInterpretRequestSchema.parse({
      text,
      previousTexts: [previous],
      sourceFileId: null,
    });
    expect(modelInterpretationText(command)).toBe(`${previous} ${text}`);
  });
  it.each([
    { text: '가'.repeat(501) },
    { text: '수정', previousTexts: ['가'.repeat(501)] },
    { text: '수정', previousTexts: [' '] },
    { text: '수정', previousTexts: Array.from({ length: 40 }, () => '수정') },
  ])('잘못된 현재 문장·이력은 모델 호출 전에 거절한다', (fields) => {
    expect(
      modelInterpretRequestSchema.safeParse({ sourceFileId: null, ...fields })
        .success,
    ).toBe(false);
  });
  it('기존 클라이언트 요청도 받고 앞뒤 공백을 정리한다', () => {
    const command = modelInterpretRequestSchema.parse({
      text: ' 고양이 ',
      sourceFileId: null,
    });
    expect(modelInterpretationText(command)).toBe('고양이');
  });
});
