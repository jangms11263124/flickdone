// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { ModelInterpretation } from '../api/contract';
import {
  genPending,
  genSendTarget,
  readMadeFile,
  readMadeModel,
  writeMadeFile,
  writeMadeModel,
} from './gen-limit';

afterEach(() => {
  sessionStorage.clear();
});

describe('genSendTarget', () => {
  it('말로 만든 모델이 없으면 무엇을 골랐든 새로 만든다', () => {
    expect(genSendTarget({ made: false, genSelected: false })).toBe('new');
  });

  it('말로 만드는 칩을 골랐으면 그 모델로 보낸다', () => {
    expect(genSendTarget({ made: true, genSelected: true })).toBe('gen');
  });

  it('다른 칩을 골랐고 말로 만든 모델이 있으면 막는다', () => {
    expect(genSendTarget({ made: true, genSelected: false })).toBe('blocked');
  });
});

describe('readMadeFile · writeMadeFile', () => {
  it('견적마다 확정한 파일을 적어 둔다', () => {
    expect(readMadeFile('Q-1')).toBeNull();
    writeMadeFile('Q-1', 'file-9');
    expect(readMadeFile('Q-1')).toBe('file-9');
    expect(readMadeFile('Q-2')).toBeNull();
  });
});

describe('genPending', () => {
  it('확정할 모델이 있을 때만 기다린다고 본다(색 · 조건 · 거절 답만 있으면 아니다)', () => {
    const interpretation = (kind: ModelInterpretation['kind']) =>
      ({ kind }) as ModelInterpretation;
    expect(genPending({ step: 'idle' }, 0)).toBe(false);
    expect(genPending({ step: 'idle' }, 1)).toBe(true);
    expect(genPending({ step: 'interpreting', text: 'a' }, 0)).toBe(true);
    expect(genPending({ step: 'job', jobId: 'mjb_1' }, 0)).toBe(true);
    expect(
      genPending(
        {
          step: 'reply',
          text: 'a',
          interpretation: interpretation('UNSUPPORTED'),
        },
        0,
      ),
    ).toBe(false);
    expect(
      genPending(
        {
          step: 'reply',
          text: 'a',
          interpretation: interpretation('NEEDS_CLARIFICATION'),
        },
        0,
      ),
    ).toBe(true);
  });
});

describe('readMadeModel · writeMadeModel', () => {
  it('확정한 말로 만든 모델을 자리(첫 화면 · 견적 번호)마다 적고 지운다', () => {
    const made = { fileId: 'fil_9', jobId: 'mjb_1', name: '고양이' };
    expect(readMadeModel('new')).toBeNull();
    writeMadeModel('new', made);
    expect(readMadeModel('new')).toEqual(made);
    expect(readMadeModel('Q-1')).toBeNull();
    writeMadeModel('new', null);
    expect(readMadeModel('new')).toBeNull();
  });

  it('모르는 형식이면 없는 것으로 본다', () => {
    sessionStorage.setItem('flickdone:model-jobs:new:model', '{"fileId":1}');
    expect(readMadeModel('new')).toBeNull();
  });
});
