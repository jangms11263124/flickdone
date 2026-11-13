/** 3D 모델로 올릴 수 있는 확장자 (docs/api.md 3장 `kind: MODEL`). 형식은 서버도 확장자로 정한다 */
export const MODEL_EXTENSIONS = ['stl', 'obj'] as const;

/** 파일당 최대 크기. 서버 `MAX_FILE_BYTES`(100 × 1024 × 1024)와 같게 둔다 */
export const MAX_MODEL_BYTES = 100 * 1024 * 1024;

/**
 * 미리보기 칩에 보일 이름: 모델 확장자(.stl · .obj)만 뗀다. 다른 확장자 · 확장자만인 이름('.stl')은 그대로 (2026-11-13 QA 후속)
 */
export function modelDisplayName(name: string) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return name;
  const ext = name.slice(dot + 1).toLowerCase();
  return (MODEL_EXTENSIONS as readonly string[]).includes(ext)
    ? name.slice(0, dot)
    : name;
}

/** 파일 단위. 올릴 때 정하고 뒤에 바꿀 수 없다 (POST /files/upload-url `unit`) */
export type LengthUnit = 'MM' | 'INCH';

/**
 * 올리기 전에 브라우저에서 거를 수 있는 문제를 고객 문구로 돌려준다. 문제가 없으면 null.
 * 서버도 같은 검사를 하므로 여기서 놓친 것은 업로드 오류로 다시 안내된다
 */
export function checkModelFile(file: { name: string; size: number }) {
  const dot = file.name.lastIndexOf('.');
  const ext = dot < 0 ? '' : file.name.slice(dot + 1).toLowerCase();
  if (!(MODEL_EXTENSIONS as readonly string[]).includes(ext)) {
    return 'STL · OBJ 파일만 올릴 수 있어요.';
  }
  if (file.size === 0) return '빈 파일이에요. 내용이 있는 파일을 올려주세요.';
  if (file.size > MAX_MODEL_BYTES) return '파일당 100MB까지 올릴 수 있어요.';
  return null;
}

/** 파일 크기를 `48.1 MB`처럼 보여 준다 (와이어프레임 14 상태 모음 표기) */
export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  // 반올림해서 1024.0 KB가 되는 크기는 MB로 보인다
  const kb = Math.round((bytes / 1024) * 10) / 10;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
