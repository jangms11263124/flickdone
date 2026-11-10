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

// 받기가 시작되기 전에 틀을 빼면 일부 브라우저에서 끊길 수 있어 넉넉히 두었다가 뺀다
const FRAME_REMOVE_DELAY_MS = 60_000;

/**
 * 서명 URL처럼 주소만 있는 파일을 브라우저 다운로드로 시작한다. 받는 이름은 서버가 정한다(Content-Disposition: attachment).
 * 로그인 토큰을 헤더로 보낼 필요가 없는 주소(저장소 서명 URL)에만 쓴다.
 *
 * 보이지 않는 iframe으로 연다. 링크를 눌러 현재 탭으로 열면 저장소가 오류로 답했을 때(서명 불일치 · 설정 문제 · 만료 등,
 * 이때는 attachment 헤더가 없다) 탭이 저장소의 오류 페이지로 넘어가 보던 화면이 사라진다. iframe이면 오류 페이지는
 * 보이지 않는 틀 안에만 뜨고 화면은 그대로 남는다. 대신 그런 실패는 화면이 알 수 없다(다른 출처라 읽을 수 없음).
 */
export function startDownload(url: string) {
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.title = '파일 받기';
  frame.src = url;
  document.body.append(frame);
  setTimeout(() => frame.remove(), FRAME_REMOVE_DELAY_MS);
}
