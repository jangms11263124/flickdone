import { describe, expect, it } from 'vitest';
import {
  MAX_MODEL_BYTES,
  checkModelFile,
  formatFileSize,
  modelDisplayName,
} from './model-file';

describe('modelDisplayName', () => {
  it('모델 확장자만 떼고 나머지는 그대로 둔다', () => {
    expect(modelDisplayName('bracket.stl')).toBe('bracket');
    expect(modelDisplayName('v2.final.Stl')).toBe('v2.final');
    expect(modelDisplayName('HOUSING.OBJ')).toBe('HOUSING');
    expect(modelDisplayName('part.3mf')).toBe('part.3mf');
    expect(modelDisplayName('.stl')).toBe('.stl');
    expect(modelDisplayName('noext')).toBe('noext');
  });
});

it('모델 표시 이름은 마지막 모델 확장자만 제거한다', () => {
  expect(modelDisplayName('v2.final.StL')).toBe('v2.final');
  expect(modelDisplayName('한글 모델.OBJ')).toBe('한글 모델');
  expect(modelDisplayName('shape.glb')).toBe('shape');
  expect(modelDisplayName('shape')).toBe('shape');
  expect(modelDisplayName('.stl')).toBe('.stl');
});

describe('checkModelFile', () => {
  it('STL · OBJ는 대소문자와 상관없이 통과', () => {
    expect(checkModelFile({ name: 'bracket.stl', size: 10 })).toBeNull();
    expect(checkModelFile({ name: 'HOUSING.OBJ', size: 10 })).toBeNull();
    expect(checkModelFile({ name: 'v2.final.Stl', size: 10 })).toBeNull();
  });

  it('다른 형식이나 확장자가 없으면 형식 안내', () => {
    expect(checkModelFile({ name: 'part.3mf', size: 10 })).toBe(
      'STL · OBJ 파일만 올릴 수 있어요.',
    );
    expect(checkModelFile({ name: 'stl', size: 10 })).toBe(
      'STL · OBJ 파일만 올릴 수 있어요.',
    );
  });

  it('빈 파일과 100MB 초과는 막고, 딱 100MB는 통과', () => {
    expect(checkModelFile({ name: 'a.stl', size: 0 })).toBe(
      '빈 파일이에요. 내용이 있는 파일을 올려주세요.',
    );
    expect(checkModelFile({ name: 'a.stl', size: MAX_MODEL_BYTES + 1 })).toBe(
      '파일당 100MB까지 올릴 수 있어요.',
    );
    expect(checkModelFile({ name: 'a.stl', size: MAX_MODEL_BYTES })).toBeNull();
  });
});

describe('formatFileSize', () => {
  it('B · KB · MB를 소수 한 자리로', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1536)).toBe('1.5 KB');
    // 반올림하면 1024.0 KB가 되는 1MiB 바로 아래는 MB로
    expect(formatFileSize(1_048_524)).toBe('1023.9 KB');
    expect(formatFileSize(1_048_570)).toBe('1.0 MB');
    expect(formatFileSize(50_436_000)).toBe('48.1 MB');
  });
});
