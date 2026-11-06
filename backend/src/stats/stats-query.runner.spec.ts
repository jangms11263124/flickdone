import { statsQueryError } from './stats-query.runner';

describe('자연어 통계 실행 오류 분류 (S15P31D110-197)', () => {
  const pgError = (code?: string) => Object.assign(new Error('db'), { code });
  it.each([
    [pgError('42501'), 422, 'PERMISSION'],
    [pgError('25006'), 422, 'PERMISSION'],
    [pgError('57014'), 422, 'TIMEOUT'],
    [pgError('54000'), 422, 'TOO_LARGE'],
    [pgError('42703'), 422, 'INVALID'],
    [new RangeError('UNSAFE_NUMBER'), 422, 'INVALID'],
    [pgError('57P01'), 503, 'DB_UNAVAILABLE'], // 서버가 접속을 끊음
    [pgError('08006'), 503, 'DB_UNAVAILABLE'],
    [pgError('ECONNRESET'), 503, 'DB_UNAVAILABLE'],
    [new Error('Connection terminated unexpectedly'), 503, 'DB_UNAVAILABLE'],
  ])('%s → %i %s', (error, status, reason) => {
    expect(statsQueryError(error)).toMatchObject({
      status,
      details: { reason },
    });
  });
});
