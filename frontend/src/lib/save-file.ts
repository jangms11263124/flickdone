// 임시 주소를 바로 지우면 일부 브라우저(Safari 등)에서 받기가 끊길 수 있어 잠시 뒤에 지운다
const REVOKE_DELAY_MS = 40_000;

/**
 * 받은 파일(Blob)을 브라우저 다운로드로 저장한다. 보이지 않는 링크를 만들어 누른 뒤 바로 뺀다.
 * 파일 이름은 그대로 저장 창 · 다운로드 목록에 쓰인다
 */
export function saveFile(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}
