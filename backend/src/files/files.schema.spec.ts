import { ANALYSIS_SETTINGS, SETTINGS_HASH } from './analysis-request';
import {
  fileFormatOf,
  fileRenameRequestSchema,
  uploadUrlRequestSchema,
} from './files.schema';

describe('fileFormatOf', () => {
  it('확장자(대소문자 무시)로 형식을 정하고, 종류와 맞아야 한다', () => {
    expect(fileFormatOf('part.STL', 'MODEL')).toBe('STL');
    expect(fileFormatOf('a.b.obj', 'MODEL')).toBe('OBJ');
    expect(fileFormatOf('scan.jpeg', 'SPEC_DOC')).toBe('JPG');
    expect(fileFormatOf('scan.Jpg', 'SPEC_DOC')).toBe('JPG');
    expect(fileFormatOf('spec.pdf', 'MODEL')).toBeNull();
    expect(fileFormatOf('part.stl', 'SPEC_DOC')).toBeNull();
  });

  it('확장자가 없거나 모르는 값(객체 기본 속성 포함)이면 null', () => {
    expect(fileFormatOf('stl', 'MODEL')).toBeNull();
    expect(fileFormatOf('part.', 'MODEL')).toBeNull();
    expect(fileFormatOf('part.exe', 'MODEL')).toBeNull();
    expect(fileFormatOf('x.constructor', 'MODEL')).toBeNull();
    expect(fileFormatOf('x.toString', 'SPEC_DOC')).toBeNull();
  });
});

describe('uploadUrlRequestSchema', () => {
  const valid = { fileName: 'a.stl', sizeBytes: 1, kind: 'MODEL', unit: 'MM' };

  it('파일 이름 앞뒤 공백을 지우고, 제어문자·빈 이름·255자 초과는 거절', () => {
    expect(
      uploadUrlRequestSchema.parse({ ...valid, fileName: ' a.stl ' }).fileName,
    ).toBe('a.stl');
    for (const fileName of [
      '',
      '   ',
      'a\tb.stl',
      'a\u007fb.stl',
      `${'a'.repeat(252)}.stl`,
    ])
      expect(
        uploadUrlRequestSchema.safeParse({ ...valid, fileName }).success,
      ).toBe(false);
    expect(
      uploadUrlRequestSchema.safeParse({ ...valid, fileName: '한글 파일.stl' })
        .success,
    ).toBe(true);
  });

  it('크기는 1 이상의 정수, unit은 필수, 모르는 필드는 거절', () => {
    for (const body of [
      { ...valid, sizeBytes: 0 },
      { ...valid, sizeBytes: 2.5 },
      { ...valid, unit: undefined },
      { ...valid, extra: true },
    ])
      expect(uploadUrlRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('fileRenameRequestSchema', () => {
  const nameOf = (name: string) => fileRenameRequestSchema.parse({ name }).name;
  const rejects = (body: unknown) =>
    expect(fileRenameRequestSchema.safeParse(body).success).toBe(false);

  it('앞뒤 공백을 지우고 끝의 .stl·.obj(대소문자 무시)를 한 번 뗀다', () => {
    expect(nameOf('  내 고양이  ')).toBe('내 고양이');
    expect(nameOf('bracket.stl')).toBe('bracket');
    expect(nameOf('bracket.OBJ')).toBe('bracket');
    expect(nameOf('bracket .stl ')).toBe('bracket');
    expect(nameOf('a.stl.stl')).toBe('a.stl');
    // 다른 확장자·중간 점은 이름의 일부로 둔다
    expect(nameOf('v1.2 part.png')).toBe('v1.2 part.png');
  });

  it('이어진 띄어쓰기는 한 칸으로 줄인다', () => {
    expect(nameOf('내   고양이')).toBe('내 고양이');
    expect(nameOf('a  b   c.stl')).toBe('a b c');
    expect(nameOf('bracket  .stl')).toBe('bracket');
    rejects({ name: 'a\t\tb' });
  });

  it('줄기는 1~100자: 비었거나 확장자뿐이면 거절, 100자 + .stl은 통과', () => {
    for (const name of ['', '   ', '.stl', ' .OBJ ', 'a'.repeat(101)])
      rejects({ name });
    expect(nameOf('가'.repeat(100))).toHaveLength(100);
    expect(nameOf(`${'a'.repeat(100)}.stl`)).toBe('a'.repeat(100));
    rejects({ name: `${'a'.repeat(101)}.stl` });
  });

  it('경로 구분·Windows 예약 문자·제어문자는 거절', () => {
    for (const c of [
      '\\',
      '/',
      ':',
      '*',
      '?',
      '"',
      '<',
      '>',
      '|',
      '\n',
      '\u007f',
    ])
      rejects({ name: `a${c}b` });
  });

  it('name은 필수 문자열이고 모르는 필드는 거절', () => {
    rejects({});
    rejects({ name: 1 });
    rejects({ name: 'a', fileName: 'a' });
  });
});

describe('분석 설정 해시', () => {
  it('설정 JSON의 SHA-256 (64자리)', () => {
    expect(SETTINGS_HASH).toMatch(/^[0-9a-f]{64}$/);
    expect(ANALYSIS_SETTINGS).toEqual({
      repair: true,
      wallPercentile: 1,
      overhangAngleDeg: 45,
    });
  });
});
