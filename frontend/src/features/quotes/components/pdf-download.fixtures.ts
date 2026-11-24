// PDF 받기 버튼 시험(견적서 · 주문서)이 같이 쓰는 도우미
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, type Mock } from 'vitest';

/**
 * 연결이 끊겨 받지 못한 뒤: 위 버튼을 다시 누르게 안내한다. 두 문장은 줄을 바꾸고, 같은 일을 하는 버튼(위 PDF 받기)을 또 두지 않는다.
 * 연결이 돌아온 뒤(recover) 다시 누르면 안내를 지우고 받는다
 */
export async function expectPdfRetryAfterOffline({
  message,
  button,
  recover,
  saveFile,
}: {
  message: string;
  button: () => HTMLElement;
  recover: () => void;
  saveFile: Mock;
}) {
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain(message);
  expect(alert.querySelectorAll('br')).toHaveLength(1);
  expect(screen.getAllByRole('button')).toHaveLength(1);

  recover();
  fireEvent.click(button());
  await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('alert')).toBeNull();
}
