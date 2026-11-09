import type { ConfigService } from '@nestjs/config';
import { QwenDfmExplanationProvider } from '../ai/qwen-dfm-explanation.provider';
import type { Env } from '../config/env';
import type { Db } from '../db/drizzle.module';
import {
  createDfmExplanationModel,
  DfmExplanationRunner,
} from './dfm-explanation.runner';

const config = (values: Partial<Env>) =>
  ({
    get: (key: keyof Env) => values[key],
  }) as unknown as ConfigService<Env, true>;

describe('DFM 설명 설정 (DFM_EXPLAIN_ENABLE_MODEL)', () => {
  it('0이면 모델을 만들지 않고, 실행기는 아무것도 하지 않는다', async () => {
    expect(
      createDfmExplanationModel(config({ DFM_EXPLAIN_ENABLE_MODEL: '0' })),
    ).toBeNull();
    const runner = new DfmExplanationRunner({} as Db, null);
    runner.start({
      quoteId: 'q',
      quoteNo: 'Q-1',
      quoteRevisionId: 'r',
      policyVersion: 'v',
      items: [
        {
          quoteRevisionItemId: 'i',
          meshAnalysisId: 'm',
          materialCode: 'STD_GREY',
          checks: [],
        },
      ],
    });
    await expect(runner.settled()).resolves.toBeUndefined();
  });

  it('1이면 공용 대기열을 쓰는 Qwen 제공자를 만든다 (주소·키는 QWEN_*)', () => {
    expect(
      createDfmExplanationModel(
        config({
          DFM_EXPLAIN_ENABLE_MODEL: '1',
          QWEN_MODEL: 'qwen-test',
          AI_MODEL_CALL_LIMIT_MODE: 'cumulative',
          AI_MVP_MAX_MODEL_CALLS: 80,
        }),
      ),
    ).toBeInstanceOf(QwenDfmExplanationProvider);
  });
});
