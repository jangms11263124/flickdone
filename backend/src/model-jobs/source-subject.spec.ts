import {
  findSourceSubject,
  SOURCE_SUBJECT_MAX_JOBS,
  SOURCE_SUBJECT_MAX_LENGTH,
  type SubjectChainJob,
} from './source-subject';

const generate = (
  subject?: string,
  promptEn = 'A cute baby cat figurine.',
) => ({
  generative: {
    mode: 'GENERATE',
    promptEn,
    openings: [],
    ...(subject && { subject }),
  },
  operations: [],
});
const shapeEdit = (subject?: string) => ({
  generative: {
    mode: 'SHAPE_EDIT',
    promptEn: 'Make both ears on the head slightly larger.',
    ...(subject && { subject }),
  },
  operations: [],
});
const precise = {
  generative: null,
  operations: [{ op: 'HOLE', face: 'BOTTOM', diameterMm: 3, through: true }],
};

/** id → 작업. 읽은 id를 순서대로 남긴다 */
function chain(jobs: Record<string, SubjectChainJob>) {
  const reads: string[] = [];
  const load = (id: string) => {
    reads.push(id);
    return Promise.resolve(jobs[id]);
  };
  return { load, reads };
}

describe('원본 작업 대상 찾기 (말로 만든 결과 다시 고치기)', () => {
  it('생성 작업의 subject를 쓴다', async () => {
    const { load, reads } = chain({});
    await expect(
      findSourceSubject(
        { plan: generate('baby cat'), sourceJobId: null },
        load,
      ),
    ).resolves.toBe('baby cat');
    expect(reads).toEqual([]);
  });

  it('생성에 subject가 없으면 생성 문장(promptEn)을 쓴다', async () => {
    await expect(
      findSourceSubject(
        { plan: generate(undefined, 'A small toy box.'), sourceJobId: null },
        chain({}).load,
      ),
    ).resolves.toBe('A small toy box.');
  });

  it('정밀 편집은 원본을 따라 올라가고, subject 없는 형태 편집의 바꾼 내용은 대상으로 쓰지 않는다', async () => {
    const { load, reads } = chain({
      shape: { plan: shapeEdit(), sourceJobId: 'gen' },
      gen: { plan: generate('baby cat'), sourceJobId: null },
    });
    await expect(
      findSourceSubject({ plan: precise, sourceJobId: 'shape' }, load),
    ).resolves.toBe('baby cat');
    expect(reads).toEqual(['shape', 'gen']);
  });

  it('형태 편집의 subject는 쓰지 않고 처음 생성의 것을 쓴다', async () => {
    // 배포 전 형태 편집은 대상 없이 해석돼 subject에 바꾼 부위가 적혀 있기도 하다
    for (const subject of ['small crown on head', 'baby cat with a crown']) {
      const { load, reads } = chain({
        shape: { plan: shapeEdit(subject), sourceJobId: 'gen' },
        gen: { plan: generate('baby cat'), sourceJobId: null },
      });
      await expect(
        findSourceSubject(
          { plan: shapeEdit(subject), sourceJobId: 'shape' },
          load,
        ),
      ).resolves.toBe('baby cat');
      expect(reads).toEqual(['shape', 'gen']);
    }
  });

  it('올린 파일에서 시작한 사슬은 형태 편집에 subject가 있어도 대상 없이 둔다', async () => {
    // 올린 파일을 정밀 편집한 결과
    await expect(
      findSourceSubject({ plan: precise, sourceJobId: null }, chain({}).load),
    ).resolves.toBeUndefined();
    // 올린 파일을 형태 편집한 결과: 대상 없이 해석하면 subject에 바꾼 부위가 오기도 한다
    for (const subject of [undefined, 'ears'])
      await expect(
        findSourceSubject(
          { plan: precise, sourceJobId: 'shape' },
          chain({ shape: { plan: shapeEdit(subject), sourceJobId: null } })
            .load,
        ),
      ).resolves.toBeUndefined();
    await expect(
      findSourceSubject(
        { plan: shapeEdit('ears'), sourceJobId: null },
        chain({}).load,
      ),
    ).resolves.toBeUndefined();
  });

  it(`사슬은 ${SOURCE_SUBJECT_MAX_JOBS}개 작업까지만 읽는다`, async () => {
    const jobs: Record<string, SubjectChainJob> = {};
    for (let i = 1; i < 20; i++)
      jobs[`p${i}`] = { plan: precise, sourceJobId: `p${i + 1}` };
    jobs.p20 = { plan: generate('baby cat'), sourceJobId: null };
    const { load, reads } = chain(jobs);
    await expect(
      findSourceSubject({ plan: precise, sourceJobId: 'p1' }, load),
    ).resolves.toBeUndefined();
    expect(reads).toHaveLength(SOURCE_SUBJECT_MAX_JOBS - 1);

    // 상한 안에서 생성 작업에 닿으면 찾는다
    const near: Record<string, SubjectChainJob> = {};
    for (let i = 1; i < SOURCE_SUBJECT_MAX_JOBS - 1; i++)
      near[`p${i}`] = { plan: precise, sourceJobId: `p${i + 1}` };
    near[`p${SOURCE_SUBJECT_MAX_JOBS - 1}`] = {
      plan: generate('baby cat'),
      sourceJobId: null,
    };
    await expect(
      findSourceSubject({ plan: precise, sourceJobId: 'p1' }, chain(near).load),
    ).resolves.toBe('baby cat');
  });

  it('원본을 읽을 수 없거나 계획이 깨졌으면 대상 없이 둔다', async () => {
    await expect(
      findSourceSubject({ plan: precise, sourceJobId: 'gone' }, chain({}).load),
    ).resolves.toBeUndefined();
    await expect(
      findSourceSubject(
        { plan: { generative: { mode: 'OTHER' } }, sourceJobId: null },
        chain({}).load,
      ),
    ).resolves.toBeUndefined();
  });

  it(`긴 생성 문장은 ${SOURCE_SUBJECT_MAX_LENGTH}자로 자른다`, async () => {
    const promptEn = Array.from({ length: 80 }, () => 'catlike').join(' ');
    const subject = await findSourceSubject(
      { plan: generate(undefined, promptEn), sourceJobId: null },
      chain({}).load,
    );
    expect(subject?.length).toBeLessThanOrEqual(SOURCE_SUBJECT_MAX_LENGTH);
    expect(promptEn.startsWith(subject ?? '-')).toBe(true);
  });
});
