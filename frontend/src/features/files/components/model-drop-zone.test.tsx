// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ModelDropZone } from './model-drop-zone';

afterEach(cleanup);

/** 파일을 담은 끌기 이벤트. jsdom에는 DataTransfer가 없어 필요한 값만 흉내 낸다 */
function fileDrag(type: string, files: File[]) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      types: ['Files'],
      items: files.map(() => ({ kind: 'file' })),
      files,
      dropEffect: 'none',
    },
  });
  return event;
}

const FILES = [new File(['a'], 'bracket_v3.stl'), new File(['b'], 'top.obj')];

describe('ModelDropZone', () => {
  it('가운데 파일 선택, 아래 줄에 형식 · 올리기 기준과 단위(올리기 전에 고름)', () => {
    const onUnitChange = vi.fn();
    render(
      <ModelDropZone unit="MM" onUnitChange={onUnitChange} onFiles={vi.fn()} />,
    );

    expect(screen.getByText('모델이 놓일 자리예요')).toBeTruthy();
    const button = screen.getByRole('button', { name: '파일 선택' });
    expect(button.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      document.getElementById(button.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toContain('STL · OBJ · 파일당 최대 100MB · 여러 파일 가능');
    expect(
      document.getElementById(button.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toContain(
      '최대 크기 200 × 125 × 210mm · 만들 수 없는 물건은 받지 않아요',
    );
    // 끌어다 놓기 안내는 가운데 문장 하나만 (머리 줄에 되풀이하지 않는다)
    expect(screen.getAllByText(/끌어다 놓/)).toHaveLength(1);
    // 말로 만들기를 쓸 수 없으면 파일 고르기만 안내한다. 터치 화면은 끌어다 놓기를 숨겨 "파일을 골라주세요." (5장 40번)
    expect(screen.getByText(/골라주세요/).textContent).toBe(
      '파일을 끌어다 놓거나 골라주세요.',
    );
    expect(screen.getByText('끌어다 놓거나').className).toContain(
      'pointer-coarse:hidden',
    );
    expect(document.body.textContent).not.toContain('말로');
    // 글자 옆에서 같은 말을 되풀이하는 아이콘은 두지 않는다 (머리 상자 · 버튼 +, 5장 19번)
    expect(button.querySelector('svg')).toBeNull();
    expect(
      screen
        .getByRole('heading', { name: '미리보기' })
        .parentElement?.querySelector('svg'),
    ).toBeNull();

    const unit = screen.getByRole('group', { name: '단위' });
    expect(unit).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'inch' }));
    expect(onUnitChange).toHaveBeenCalledWith('INCH');
  });

  it('말로 만들기를 쓸 수 있으면 가운데 문장에서 말로 만들기도 안내한다 (터치 화면은 고르거나)', () => {
    render(
      <ModelDropZone
        unit="MM"
        onUnitChange={vi.fn()}
        onFiles={vi.fn()}
        textToModel
      />,
    );

    expect(screen.getByText(/말로\s+만들어보세요/)).toBeTruthy();
    expect(screen.getByText('끌어다 놓거나').className).toContain(
      'pointer-coarse:hidden',
    );
    expect(screen.getByText('고르거나').className).toContain(
      'pointer-coarse:inline',
    );
  });

  it('파일을 끌고 들어오면 칸 전체가 놓는 자리로 바뀐다 (머리 줄은 제목만, 5장 40번)', () => {
    render(
      <ModelDropZone unit="MM" onUnitChange={vi.fn()} onFiles={vi.fn()} />,
    );
    const button = screen.getByRole('button', { name: '파일 선택' });
    button.focus();

    act(() => {
      globalThis.dispatchEvent(fileDrag('dragenter', FILES));
    });

    expect(screen.getByText('놓으면 바로 올라가요')).toBeTruthy();
    // 안내는 원래 내용 위에 겹친다. 내용을 빼지 않아야 끌고 나간 것을 놓치지 않고 포커스도 그대로다
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(
      screen.getByText('놓으면 바로 올라가요').closest('.pointer-events-none'),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: '미리보기' }).parentElement
        ?.textContent,
    ).toBe('미리보기');
    expect(
      screen.getByRole('region', { name: '미리보기' }).dataset.dragging,
    ).toBe('true');
  });

  it('화면 어디에 놓아도 올리고, 놓으면 원래 모습으로 돌아온다', () => {
    const onFiles = vi.fn();
    render(
      <ModelDropZone unit="MM" onUnitChange={vi.fn()} onFiles={onFiles} />,
    );

    act(() => {
      globalThis.dispatchEvent(fileDrag('dragenter', FILES));
    });
    act(() => {
      globalThis.dispatchEvent(fileDrag('drop', FILES));
    });

    expect(onFiles).toHaveBeenCalledWith(FILES);
    expect(screen.getByText('모델이 놓일 자리예요')).toBeTruthy();
    expect(screen.queryByText('놓으면 바로 올라가요')).toBeNull();
  });

  it('끌고 들어왔다가 놓지 않고 나가면 안내를 거둔다', () => {
    render(
      <ModelDropZone unit="MM" onUnitChange={vi.fn()} onFiles={vi.fn()} />,
    );

    act(() => {
      globalThis.dispatchEvent(fileDrag('dragenter', FILES));
    });
    act(() => {
      globalThis.dispatchEvent(fileDrag('dragleave', FILES));
    });

    expect(screen.queryByText('놓으면 바로 올라가요')).toBeNull();
    expect(screen.getByRole('button', { name: '파일 선택' })).toBeTruthy();
  });

  it('잠기면 파일 선택 · 단위를 막고 놓아도 올리지 않는다', () => {
    const onFiles = vi.fn();
    render(
      <ModelDropZone
        unit="MM"
        onUnitChange={vi.fn()}
        onFiles={onFiles}
        disabled
      />,
    );

    expect(
      (screen.getByRole('button', { name: '파일 선택' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByRole('radio', { name: 'mm' }).matches(':disabled')).toBe(
      true,
    );
    act(() => {
      globalThis.dispatchEvent(fileDrag('drop', FILES));
    });
    expect(onFiles).not.toHaveBeenCalled();
  });
});
