import { ANALYSIS_SETTINGS, SETTINGS_HASH } from './analysis-request';
import { fileFormatOf, uploadUrlRequestSchema } from './files.schema';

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
