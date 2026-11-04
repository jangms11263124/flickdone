import { validateExtraction } from './intake-validation';
import {
  intakeExtraction,
  intakeInput,
} from '../../test/support/intake.fixture';

describe('사양서 후공정과 고객 선택 보존', () => {
  it('사양서의 실제 근거로 처음 후공정을 채울 수 있다', () => {
    const input = intakeInput();
    input.history = [{ round: 0, questions: [], answer: input.text }];
    input.text = '사양서대로 제작해 주세요';
    input.specPages = [{ page: 1, text: '후가공: 표면 연마' }];
    const raw = intakeExtraction({
      finishes: { mode: 'specified', codes: ['SANDING'] },
      raw_fields: {
        material: '투명 레진',
        quantity: '2개',
        finishes: '표면 연마',
        due: null,
      },
    });
    expect(validateExtraction(raw, input)).toEqual([]);
    input.items[0]!.current.finishCodes = ['PAINTING'];
    expect(validateExtraction(raw, input)).toContain('STALE_FINISH_OVERRIDE');
    input.items[0]!.current.finishCodes = [];
    input.specPages = [{ page: 1, text: '후공정 언급 없음' }];
    expect(validateExtraction(raw, input)).toContain('UNSUPPORTED_EVIDENCE');
  });
});
