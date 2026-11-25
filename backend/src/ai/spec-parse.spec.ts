import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  fileKey,
  MAX_SPEC_LINE_LENGTH,
  matchSpecRows,
  parseSpecText,
  specCovered,
  specFileNames,
  specOptions,
  parenContents,
  withoutParenGroups,
  specParseSummary,
  type SpecParsePolicy,
  type SpecRow,
} from './spec-parse';

const samples = resolve(__dirname, '../../test/support/spec-samples');
const sample = JSON.parse(
  readFileSync(
    resolve(__dirname, '../../test/support/intake-policy.sample.json'),
    'utf8',
  ),
) as {
  materials: { code: string; name: string }[];
  finishes: { code: string; name: string; required?: boolean }[];
};
const policy: SpecParsePolicy = {
  materials: sample.materials.map(({ code, name }) => ({ code, name })),
  finishes: sample.finishes
    .filter((finish) => !finish.required)
    .map(({ code, name }) => ({ code, name })),
};
const TODAY = '2026-11-14';
/** 운영 BE와 같은 poppler 22.12 `pdftotext -layout` 출력 (t0N-*.pdf에서 만듦) */
const pdfText = (name: string) =>
  readFileSync(resolve(samples, `${name}.txt`), 'utf8').split('\f');
const parse = (pages: string[]) => parseSpecText(pages, policy, TODAY);

describe('사양서 글자 PDF 파싱 (2차 QA 39)', () => {
  it("'라벨: 값' 줄: 파일 이름과 함께 재질·수량·고정밀·후처리·희망 수령일을 읽는다", () => {
    const result = parse(pdfText('t01-label'));
    expect(result.status).toBe('PARSED');
    expect(result.requestedDueDate?.value).toBe('2026-11-25');
    expect(result.rows).toEqual([
      {
        fileName: 'case.stl',
        materialCode: { value: 'STD_WHITE', raw: '스탠다드 화이트' },
        quantity: { value: 5, raw: '5개' },
        layerHeightMm: { value: 0.05, raw: '예' },
        finishCodes: { value: ['SANDING'], raw: '표면 연마' },
      },
    ]);
  });

  it('칸 사이가 공백 하나인 파일별 표도 행마다 읽는다(별칭을 긴 것부터 맞춤)', () => {
    const result = parse(pdfText('t02-file-table'));
    expect(result.requestedDueDate?.value).toBe('2026-11-28');
    expect(
      result.rows.map((row) => [
        row.fileName,
        row.materialCode?.value,
        row.quantity?.value,
        row.layerHeightMm?.value,
        row.finishCodes?.value,
      ]),
    ).toEqual([
      ['bracket_v2.stl', 'CLEAR', 12, null, ['CLEAR_COAT']],
      ['cover.stl', 'STD_GREY', 3, 0.05, ['PAINTING']],
      ['clip.obj', 'TOUGH_2000', 40, null, []],
    ]);
    expect(result.unmatched).toEqual([]);
  });

  it('여러 쪽 문서에서 둘째 쪽의 표(라벨 · 값 두 칸)를 읽고 본문 글은 넘어간다', () => {
    const result = parse(pdfText('t03-three-pages'));
    expect(result.requestedDueDate?.value).toBe('2026-11-27');
    expect(
      result.rows.map((row) => [
        row.fileName,
        row.materialCode?.value,
        row.quantity?.value,
        row.layerHeightMm?.value,
        row.finishCodes?.value,
      ]),
    ).toEqual([[null, 'HIGH_TEMP', 2, 0.05, ['SANDING']]]);
  });

  it('크기는 읽지 않는다(2차 QA 41)', () => {
    const result = parse(['재질: 투명\n크기: X 50mm Y 30mm Z 20mm\n수량: 3']);
    expect(result.rows).toEqual([
      {
        fileName: null,
        materialCode: { value: 'CLEAR', raw: '투명' },
        quantity: { value: 3, raw: '3' },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('50');
  });

  it.each([
    [
      '그레이와 화이트 둘 다',
      '재질: 그레이 또는 화이트',
      'materialCode',
      'AMBIGUOUS',
    ],
    ['모르는 재질', '재질: ABS', 'materialCode', 'UNKNOWN'],
    ['수량 범위 밖', '수량: 20000개', 'quantity', 'OUT_OF_RANGE'],
    ['고정밀 값이 애매함', '고정밀: 검토 후 결정', 'layerHeightMm', 'UNKNOWN'],
  ])('%s → 추측하지 않고 unmatched', (_, text, field, reason) => {
    const result = parse([text]);
    expect(result.status).toBe('EMPTY');
    expect(result.rows).toEqual([]);
    expect(result.unmatched).toEqual([
      expect.objectContaining({ field, reason }),
    ]);
  });

  it("후처리 '없음'은 선택 후처리를 비운다", () => {
    expect(parse(['후처리: 없음'])).toMatchObject({
      status: 'PARSED',
      rows: [{ fileName: null, finishCodes: { value: [] } }],
    });
    expect(
      parse(['후가공: 추가 후처리 없음']).rows[0]?.finishCodes?.value,
    ).toEqual([]);
  });

  it.each([
    ['2026.11.30', '2026-11-30'],
    ['2026년 12월 3일까지', '2026-12-03'],
    ['11/20', '2026-11-20'],
    ['12월 1일', '2026-12-01'],
    // 이미 지난 달·날이면 다음 해
    ['1월 5일', '2027-01-05'],
  ])('희망 수령일 %s → %s', (text, value) => {
    expect(parse([`희망 수령일: ${text}`]).requestedDueDate?.value).toBe(value);
  });

  it.each([
    ['연도 없는 날이 먼저면 그 날', 'a.stl 3 11/27 2026-12-01', '2026-11-27'],
    ['연도 있는 날이 먼저면 그 날', 'a.stl 3 2026-12-01 11/27', '2026-12-01'],
    ['같은 자리면 연도 있는 날', 'a.stl 3 2026.12.01', '2026-12-01'],
  ])('표 행의 날짜는 처음 나온 하나만 읽는다: %s', (_, row, value) => {
    expect(parse([`파일명 수량 납기\n${row}`]).requestedDueDate?.value).toBe(
      value,
    );
  });

  it('희망 수령일이 여럿이면 가장 이른 날', () => {
    expect(
      parse(['납기: 2026-12-10\n희망 수령일: 2026-11-30']).requestedDueDate
        ?.value,
    ).toBe('2026-11-30');
  });

  it('제작 조건 말이 섞인 문장은 표 머리글로 보지 않는다', () => {
    const result = parse([
      '재질과 수량을 확인해 주세요\n투명 3개 정도 생각합니다',
    ]);
    expect(result.status).toBe('EMPTY');
  });

  it('파일 이름이 다시 나오면 새 묶음으로 읽는다', () => {
    const result = parse([
      '파일: a.stl\n재질: 화이트\n수량: 2\n파일: b.obj\n재질: 투명\n수량: 7',
    ]);
    expect(
      result.rows.map((row) => [
        row.fileName,
        row.materialCode?.value,
        row.quantity?.value,
      ]),
    ).toEqual([
      ['a.stl', 'STD_WHITE', 2],
      ['b.obj', 'CLEAR', 7],
    ]);
  });
});

describe('파일 이름 비교 키', () => {
  it('대소문자 · 확장자 · 점 · 밑줄 · 하이픈 · 공백을 무시한다', () => {
    expect(fileKey('Cover.STL')).toBe(fileKey('cover.stl'));
    expect(fileKey('coverstl')).toBe(fileKey('cover.stl'));
    expect(fileKey('bracket_v2.stl')).toBe(fileKey('bracket-v2.stl'));
    expect(fileKey('a.stl')).not.toBe(fileKey('b.stl'));
  });
});

describe('글에서 파일 이름 뽑기 (구분 문자로 자른 뒤 낱말마다)', () => {
  it.each([
    ['cover.stl.', ['cover.stl']],
    ['a.stl.obj', ['a.stl.obj']],
    ['a.stl-b.stl', ['a.stl-b.stl']],
    ['part.stlx', []],
    ['a.stl_b', []],
    ['.stl', []],
    ['부품.stl가', ['부품.stl']],
    ['x.STL|y.Obj', ['x.STL', 'y.Obj']],
    ['a.stl b.obj　c.stl', ['a.stl', 'b.obj', 'c.stl']],
    ['"a.stl",[b.obj];c:d.stl', ['a.stl', 'b.obj', 'd.stl']],
    ['model (1).stl', ['(1).stl']],
  ])('%j → %j', (text, names) => {
    expect(specFileNames(text)).toEqual(names);
  });

  it('점이 이어진 10만 자 낱말도 길이에 비례한 시간에 끝난다(되돌아가며 다시 훑지 않음)', () => {
    const text = 'a.'.repeat(50_000);
    const started = performance.now();
    expect(specFileNames(text)).toEqual([]);
    expect(specFileNames(`${text}stl`)).toEqual([`${text}stl`]);
    // 줄 전체를 전역 정규식으로 훑던 방식은 2만 자에 0.2초, 10만 자면 수 초 걸렸다
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('10만 자 줄이 든 사양서도 바로 끝나고, 상한보다 긴 줄은 빈 줄처럼 건너뛴다', () => {
    const long = [
      'a.'.repeat(50_000),
      `${' '.repeat(99_999)}x`,
      `재질${' '.repeat(99_998)}\r`,
    ];
    const started = performance.now();
    const result = parse([
      ['파일명: cover.stl', ...long, '수량: 3'].join('\n'),
    ]);
    expect(performance.now() - started).toBeLessThan(100);
    expect(result.rows).toEqual([
      expect.objectContaining({
        fileName: 'cover.stl',
        quantity: { value: 3, raw: '3' },
      }),
    ]);
    expect(result.unmatched).toEqual([]);
  });

  it('상한 길이까지의 줄은 그대로 읽는다', () => {
    const line = `수량: 3${' '.repeat(MAX_SPEC_LINE_LENGTH - '수량: 3'.length)}`;
    expect(line).toHaveLength(MAX_SPEC_LINE_LENGTH);
    expect(parse([line]).rows[0]?.quantity?.value).toBe(3);
    expect(parse([`${line} `]).rows).toEqual([]);
  });

  it.each([
    ['a(b)c', 'ac'],
    ['a(b(c)d)e', 'ad)e'],
    ['()', ''],
    ['x(y', 'x(y'],
    ['(a)(b', '(b'],
    ['a)b(c)', 'a)b'],
    ['0.05mm(고정밀)', '0.05mm'],
    ['', ''],
  ])(
    '괄호 묶음 지우기 %j → %j (괄호 정규식 치환과 같은 결과)',
    (text, want) => {
      expect(withoutParenGroups(text)).toBe(want);
    },
  );

  it('닫는 괄호 없는 "("가 10만 개여도 바로 끝나고, 고정밀 값은 읽지 않는다', () => {
    const started = performance.now();
    expect(withoutParenGroups('('.repeat(100_000))).toBe('('.repeat(100_000));
    expect(parse([`고정밀: ${'('.repeat(1_990)}`]).rows).toEqual([]);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it.each([
    ['터프(Tough)', ['Tough']],
    ['a(b)(c)', ['b', 'c']],
    ['()(x)', ['x']],
    ['(()x)', ['(']],
    ['a((b)c)', ['(b']],
    ['x(y', []],
    ['', []],
  ])('괄호 안 글 %j → %j (괄호 정규식 matchAll과 같은 결과)', (text, want) => {
    expect(parenContents(text)).toEqual(want);
  });

  it('닫는 괄호 없는 "("가 10만 개여도 괄호 안 글 찾기는 바로 끝난다', () => {
    const started = performance.now();
    expect(parenContents('('.repeat(100_000))).toEqual([]);
    expect(parenContents('()'.repeat(50_000))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('수량 뒤 공백이 길고 다른 글이 붙으면 바로 끝나고 읽지 않는다', () => {
    const started = performance.now();
    const result = parse([`수량: 5${' '.repeat(1_980)}x`]);
    expect(performance.now() - started).toBeLessThan(100);
    expect(result.rows).toEqual([]);
    expect(parse(['수량: 5 개 (예비 포함)']).rows[0]?.quantity?.value).toBe(5);
    expect(parse(['수량: 1,000 pcs']).rows[0]?.quantity?.value).toBe(1000);
  });

  it.each([
    ['11.27', '2026-11-27'],
    ['11.27일', '2026-11-27'],
    ['11.27 일 까지', '2026-11-27'],
    ['~ 11.27까지  ', '2026-11-27'],
    ['11.27 까지', '2026-11-27'],
  ])("점 날짜 '%s'는 그 값만 있을 때 읽는다", (text, value) => {
    expect(parse([`희망 수령일: ${text}`]).requestedDueDate?.value).toBe(value);
  });

  it('점 날짜 뒤 공백이 길고 다른 글이 붙으면 바로 끝나고 읽지 않는다', () => {
    const started = performance.now();
    const result = parse([`희망 수령일: 1.1${' '.repeat(1_980)}x`]);
    expect(performance.now() - started).toBeLessThan(100);
    expect(result.requestedDueDate).toBeUndefined();
    expect(result.unmatched).toEqual([
      expect.objectContaining({ field: 'requestedDueDate', reason: 'UNKNOWN' }),
    ]);
  });

  // 짝 없는 CR, U+2028(줄 구분), U+2029(문단 구분). 정규식의 '.'이 넘지 못하는 줄 끝 글자다
  const LINE_ENDS = [0x0d, 0x2028, 0x2029].map((code) => [
    code.toString(16),
    String.fromCodePoint(code),
  ]);

  it.each(LINE_ENDS)(
    '라벨 뒤 긴 공백 다음에 줄 끝 글자(%s)가 있어도 바로 끝난다',
    (_, end) => {
      const started = performance.now();
      const result = parse([`재질${' '.repeat(1_990)}x${end}y`]);
      expect(performance.now() - started).toBeLessThan(100);
      // 줄 끝 글자 앞까지가 '재질   x' 한 줄이다(모르는 재질)
      expect(result).toEqual(
        expect.objectContaining({
          status: 'EMPTY',
          rows: [],
          unmatched: [{ field: 'materialCode', raw: 'x', reason: 'UNKNOWN' }],
        }),
      );
    },
  );

  it.each(LINE_ENDS)('줄 끝 글자(%s)에서도 줄을 나눠 읽는다', (_, end) => {
    const result = parse([`파일명: a.stl${end}재질: 투명${end}수량: 3`]);
    expect(result.rows).toEqual([
      expect.objectContaining({
        fileName: 'a.stl',
        materialCode: expect.objectContaining({ value: 'CLEAR' }) as unknown,
        quantity: { value: 3, raw: '3' },
      }),
    ]);
  });

  it('앞 공백이 상한 길이만큼인 줄이 많아도 줄 길이에 비례한 시간에 끝난다', () => {
    const line = `${' '.repeat(MAX_SPEC_LINE_LENGTH - 1)}x`;
    const started = performance.now();
    // 앞 공백을 떼지 않고 라벨 정규식에 넣으면 이 글에 수 초 걸렸다
    expect(
      parse([Array.from({ length: 1000 }, () => line).join('\n')]),
    ).toEqual(
      expect.objectContaining({ status: 'EMPTY', rows: [], unmatched: [] }),
    );
    expect(performance.now() - started).toBeLessThan(100);
    expect(parse(['   -  수량: 3']).rows[0]?.quantity?.value).toBe(3);
  });
});

describe('품목에 넣기 (파일 이름별 · 덮어쓰기)', () => {
  const row = (fileName: string | null, extra: Partial<SpecRow> = {}) => ({
    fileName,
    ...extra,
  });
  const items = [
    { itemNo: 1, fileName: 'bracket_v2.stl' },
    { itemNo: 2, fileName: 'Cover.STL' },
    { itemNo: 3, fileName: 'extra.stl' },
  ];

  it('파일 이름이 맞는 품목에만 넣고, 사양서에 없는 품목은 건드리지 않는다', () => {
    const matched = matchSpecRows(
      [
        row('bracket_v2.stl', { quantity: { value: 12, raw: '12' } }),
        row('coverstl', { quantity: { value: 3, raw: '3' } }),
      ],
      items,
    );
    expect([...matched].map(([no, r]) => [no, r.quantity?.value])).toEqual([
      [1, 12],
      [2, 3],
    ]);
  });

  it('파일 이름 없는 행이 하나면: 파일별 행이 없을 때 모든 품목, 있을 때는 빈 칸만 채운다', () => {
    const shared = row(null, {
      materialCode: { value: 'STD_WHITE', raw: '화이트' },
    });
    expect([...matchSpecRows([shared], items).keys()]).toEqual([1, 2, 3]);
    const matched = matchSpecRows(
      [shared, row('cover.stl', { quantity: { value: 3, raw: '3' } })],
      items,
    );
    expect([...matched.keys()]).toEqual([2]);
    expect(matched.get(2)).toMatchObject({
      materialCode: { value: 'STD_WHITE' },
      quantity: { value: 3 },
    });
  });

  it('어느 품목인지 모르면 넣지 않는다: 이름 없는 행이 여럿, 같은 키의 품목이 둘', () => {
    expect(matchSpecRows([row(null), row(null)], items).size).toBe(0);
    expect(
      matchSpecRows(
        [row('a.stl', { quantity: { value: 1, raw: '1' } })],
        [
          { itemNo: 1, fileName: 'a.stl' },
          { itemNo: 2, fileName: 'a.obj' },
        ],
      ).size,
    ).toBe(0);
  });

  const materials = [
    {
      code: 'STD_WHITE',
      layerHeightsMm: [0.05, 0.1],
      allowedFinishCodes: ['SANDING', 'PAINTING'],
    },
    {
      code: 'TOUGH_2000',
      layerHeightsMm: [0.1],
      allowedFinishCodes: ['SANDING'],
    },
  ];
  const current = {
    materialCode: 'STD_WHITE',
    quantity: 5,
    finishCodes: ['PAINTING'],
    layerHeightMm: 0.05,
  };

  it('읽은 칸은 덮어쓰고 읽지 못한 칸은 지금 값을 둔다', () => {
    expect(
      specOptions(
        row(null, { quantity: { value: 9, raw: '9' } }),
        current,
        materials,
      ),
    ).toEqual({ ...current, quantity: 9 });
  });

  it('재질이 바뀌면 새 재질에서 안 되는 후처리 · 고정밀은 뺀다', () => {
    expect(
      specOptions(
        row(null, { materialCode: { value: 'TOUGH_2000', raw: '터프' } }),
        current,
        materials,
      ),
    ).toEqual({
      materialCode: 'TOUGH_2000',
      quantity: 5,
      finishCodes: [],
      layerHeightMm: null,
    });
  });
});

describe('잘못 읽어 검토 없이 들어가지 않게 (값을 넣지 않고 unmatched)', () => {
  it.each([
    ['부정이 섞인 후처리', '후처리: 도색 없음', 'finishCodes'],
    ['뜻을 뒤집는 앞 글자', '재질: 불투명', 'materialCode'],
    ['공차로 보이는 정밀도', '정밀도: ±0.1mm', 'layerHeightMm'],
    ['앞에 다른 말이 있는 수량', '수량: 총 5개', 'quantity'],
    ['세트 단위 수량', '수량: 3세트', 'quantity'],
    ['set 단위 수량', '수량: 2 set', 'quantity'],
    ['대 단위 수량', '수량: 1대', 'quantity'],
  ])('%s: %s', (_, text, field) => {
    const result = parse([text]);
    expect(result.rows).toEqual([]);
    expect(result.unmatched).toEqual([expect.objectContaining({ field })]);
  });

  it.each([
    ['5개', 5],
    ['12', 12],
    ['2 EA', 2],
    ['3pcs', 3],
    ['1,000개 (예비 포함)', 1000],
  ])('낱개 단위 수량은 읽는다: %s', (text, value) => {
    expect(parse([`수량: ${text}`]).rows[0]?.quantity?.value).toBe(value);
  });

  it('표 칸의 세트 · set · 대 수량도 읽지 않는다', () => {
    const result = parse([
      '파일명 재질 수량\na.stl 투명 3세트\nb.stl 화이트 2set\nc.stl 투명 4',
    ]);
    expect(
      result.rows.map((row) => [row.fileName, row.quantity?.value]),
    ).toEqual([
      ['a.stl', undefined],
      ['b.stl', undefined],
      ['c.stl', 4],
    ]);
    expect(
      result.unmatched.filter((entry) => entry.field === 'quantity'),
    ).toHaveLength(2);
  });

  it.each([
    ['라벨 낱말로 시작하는 문장', '수량 증감은 ±10% 허용합니다'],
    ['날짜가 아닌 납기 글', '납기 지연 시 3.5일 이내 통보'],
  ])('%s는 읽지 않는다: %s', (_, text) => {
    const result = parse([text]);
    expect(result.rows).toEqual([]);
    expect(result.requestedDueDate).toBeUndefined();
  });

  it("재질 이름 안의 수('Tough 2000')를 표의 수량으로 읽지 않는다", () => {
    const result = parse([
      '파일명 재질 수량 고정밀 후처리\nx.stl Tough 2000 아니요 없음',
    ]);
    expect(result.rows[0]?.materialCode?.value).toBe('TOUGH_2000');
    expect(result.rows[0]?.quantity).toBeUndefined();
    expect(result.unmatched).toEqual([
      expect.objectContaining({ field: 'quantity' }),
    ]);
  });

  it('읽지 못한 표 행은 그 행만 건너뛰고 뒤 행은 읽는다', () => {
    const result = parse([
      '파일명 재질 수량\na.stl b.stl 투명 3\nc.stl 화이트 2',
    ]);
    expect(result.rows.map((row) => row.fileName)).toEqual(['c.stl']);
    expect(result.unmatched).toEqual([
      expect.objectContaining({ field: 'row' }),
    ]);
  });
});

describe('다 맞춰 넣었는지 (고객 알림 말을 고르는 데만 쓴다)', () => {
  const parsed = (text: string) => ({
    ...parse([text]),
    source: { format: 'PDF', method: 'PDF_TEXT' as const, pages: 1 },
    errorCode: null,
  });
  const one = [{ fileName: 'case.stl' }];

  it('읽은 값을 모두 지금 품목에 넣을 수 있으면 참', () => {
    expect(specCovered(parsed('재질: 투명\n수량: 3'), one)).toBe(true);
    expect(
      specCovered(parsed('파일: case.stl\n수량: 3'), [
        { fileName: 'case.stl' },
        { fileName: 'other.stl' },
      ]),
    ).toBe(true);
  });

  it.each([
    ['못 맞춘 칸이 있음', '재질: ABS\n수량: 3', one],
    ['파일 이름이 품목과 안 맞음', '파일: other.stl\n수량: 3', one],
    ['이름 없는 행이 둘', '재질: 투명\n수량: 3\n재질: 화이트\n수량: 2', one],
    [
      '같은 이름의 품목이 둘',
      '파일: a.stl\n수량: 3',
      [{ fileName: 'a.stl' }, { fileName: 'a.obj' }],
    ],
    ['읽은 값 없음', '안내 글만 있음', one],
  ])('%s → 거짓', (_, text, items) => {
    expect(specCovered(parsed(text), items)).toBe(false);
  });

  it('응답 요약은 상태 · 읽은 칸(화면 순서) · 다 맞춤', () => {
    const result = {
      ...parse(pdfText('t02-file-table')),
      source: { format: 'PDF', method: 'PDF_TEXT' as const, pages: 1 },
      errorCode: null,
    };
    const items = ['bracket_v2.stl', 'cover.stl', 'clip.obj'].map(
      (fileName) => ({ fileName }),
    );
    expect(specParseSummary(result, items)).toEqual({
      status: 'PARSED',
      fields: [
        'materialCode',
        'layerHeightMm',
        'quantity',
        'finishCodes',
        'requestedDueDate',
      ],
      complete: true,
    });
    expect(specParseSummary(result, items.slice(0, 2))?.complete).toBe(false);
    expect(specParseSummary(null, items)).toBeNull();
  });
});
