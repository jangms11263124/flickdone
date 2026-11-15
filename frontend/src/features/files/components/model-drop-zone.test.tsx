// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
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
  it('가운데 파일 선택, 아래 줄에 형식 · 용량 한 줄과 단위(올리기 전에 고름)', () => {
    const onUnitChange = vi.fn();
    render(
      <ModelDropZone unit="MM" onUnitChange={onUnitChange} onFiles={vi.fn()} />,
    );

    // 제목('3D 파일을 올려주세요')은 두지 않는다 (S15P31D110-370)
    expect(screen.queryByText('3D 파일을 올려주세요')).toBeNull();
    const button = screen.getByRole('button', { name: '파일 선택' });
    expect(button.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      document.getElementById(button.getAttribute('aria-describedby') ?? '')
        ?.textContent,
    ).toBe('STL · OBJ · 파일당 100MB까지 · 여러 파일 가능');
    // 벽 두께 · 크기 제한은 올린 뒤 제작 검사 결과로 알려 올리기 전에는 두지 않는다 (S15P31D110-344)
    expect(document.body.textContent).not.toContain('벽 두께');
    expect(document.body.textContent).not.toContain('210mm');
    // 끌어다 놓기 안내는 가운데 문장 하나만 (머리 줄에 되풀이하지 않는다)
    expect(screen.getAllByText(/끌어다 놓/)).toHaveLength(1);
    // 대화로 만들기를 쓸 수 없으면 파일 고르기만 안내한다. 터치 화면은 끌어다 놓기를 숨겨 "파일을 골라주세요." (5장 40번)
    expect(screen.getByText(/골라주세요/).textContent).toBe(
      '파일을 끌어다 놓거나 골라주세요.',
    );
    expect(screen.getByText('끌어다 놓거나').className).toContain(
      'pointer-coarse:hidden',
    );
    expect(document.body.textContent).not.toContain('대화로');
    // 글자 옆에서 같은 말을 되풀이하는 아이콘은 두지 않는다 (머리 상자 · 버튼 +, 5장 19번)
    expect(button.querySelector('svg')).toBeNull();
    expect(
      screen
        .getByRole('heading', { name: '미리보기' })
        .parentElement?.querySelector('svg'),
    ).toBeNull();

    // 그룹 이름은 한 번만 읽힌다(보이는 '단위' 글자는 읽지 않고 그룹 이름으로만)
    const unit = screen.getByRole('radiogroup', {
      name: '이 파일의 원본 단위',
    });
    expect(
      within(unit).getByText('이 파일의 원본 단위').getAttribute('aria-hidden'),
    ).toBe('true');
    expect(unit.querySelector('legend')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'inch' }));
    expect(onUnitChange).toHaveBeenCalledWith('INCH');
  });

  it('대화로 만들기를 쓸 수 있으면 가운데 문장에서 대화로 만들기도 안내한다 (터치 화면은 고르거나)', () => {
    render(
      <ModelDropZone
        unit="MM"
        onUnitChange={vi.fn()}
        onFiles={vi.fn()}
        textToModel
      />,
    );

    expect(screen.getByText(/대화로\s+만들어보세요/)).toBeTruthy();
    expect(screen.getByText('끌어다 놓거나').className).toContain(
      'pointer-coarse:hidden',
    );
    expect(screen.getByText('고르거나').className).toContain(
      'pointer-coarse:inline',
    );
  });

  it("좁은 화면은 '파일 선택' 아래 '대화로 만들기'(테두리 버튼)를 두고, 넘긴 함수가 없거나 대화로 만들기를 못 쓰면 두지 않는다 (S15P31D110-344)", () => {
    const onTextToModel = vi.fn();
    const { rerender } = render(
      <ModelDropZone
        unit="MM"
        onUnitChange={vi.fn()}
        onFiles={vi.fn()}
        textToModel
        onTextToModel={onTextToModel}
      />,
    );

    const talk = screen.getByRole('button', { name: '대화로 만들기' });
    // 넓은 화면은 오른쪽 칸 입력창이 바로 보여 숨긴다
    expect(talk.className).toContain('lg:hidden');
    fireEvent.click(talk);
    expect(onTextToModel).toHaveBeenCalledTimes(1);

    rerender(
      <ModelDropZone
        unit="MM"
        onUnitChange={vi.fn()}
        onFiles={vi.fn()}
        onTextToModel={onTextToModel}
      />,
    );
    expect(screen.queryByRole('button', { name: '대화로 만들기' })).toBeNull();
  });

  it("올리는 파일이 있으면 빈 칸 안내를 거두고 '파일 더 올리기'를 테두리 버튼으로 낮춘다 (S15P31D110-344)", () => {
    render(
      <ModelDropZone
        unit="MM"
        onUnitChange={vi.fn()}
        onFiles={vi.fn()}
        textToModel
        onTextToModel={vi.fn()}
      >
        <p>올리는 파일 목록</p>
      </ModelDropZone>,
    );

    expect(screen.queryByText('3D 파일을 올려주세요')).toBeNull();
    // 파일이 있으면 회원 글도 조건 글이라 대화로 만들기를 안내하지 않는다
    expect(document.body.textContent).not.toMatch(/대화로/);
    expect(screen.getByText(/더\s+골라주세요/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '파일 선택' })).toBeNull();
    const more = screen.getByRole('button', { name: '파일 더 올리기' });
    // 주 버튼(파랑)은 아래 다음 할 일에 양보한다 (docs/ui-rules.md 2.1)
    expect(more.className).not.toContain('bg-primary');
  });

  it("칩 줄이 있으면 머리 줄 오른쪽 끝에 '파일 추가'를 두어 같은 고르기 창을 열고, 머리 줄 높이는 파일이 있든 없든 같다 (S15P31D110-370)", () => {
    const onFiles = vi.fn();
    const props = { unit: 'MM' as const, onUnitChange: vi.fn(), onFiles };
    const { container, rerender } = render(<ModelDropZone {...props} />);
    const header = () =>
      screen.getByRole('heading', { name: '미리보기' }).parentElement;
    expect(header()?.className).toContain('min-h-14');
    expect(screen.queryByRole('button', { name: '파일 추가' })).toBeNull();

    rerender(
      <ModelDropZone
        {...props}
        stage={<p>3D</p>}
        tray={<ul aria-label="올린 파일" />}
      />,
    );
    expect(header()?.className).toContain('min-h-14');
    const add = screen.getByRole('button', { name: '파일 추가' });
    expect(header()?.lastElementChild).toBe(add);
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    const click = vi.spyOn(input as HTMLInputElement, 'click');
    fireEvent.click(add);
    expect(click).toHaveBeenCalledTimes(1);
    fireEvent.change(input as HTMLInputElement, { target: { files: FILES } });
    expect(onFiles).toHaveBeenCalledWith(FILES);
  });

  it("마지막 파일을 빼 미리보기가 빈 칸으로 돌아오고 포커스를 잃었으면 '파일 선택'으로 옮긴다 (S15P31D110-344)", () => {
    const props = {
      unit: 'MM' as const,
      onUnitChange: vi.fn(),
      onFiles: vi.fn(),
    };
    const { rerender } = render(
      <ModelDropZone {...props} stage={<button type="button">칩</button>}>
        <p>다음 할 일</p>
      </ModelDropZone>,
    );
    // 누른 칩이 사라지면 브라우저는 포커스를 body로 옮긴다
    screen.getByRole('button', { name: '칩' }).focus();
    rerender(<ModelDropZone {...props} />);

    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '파일 선택' }),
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

    expect(screen.getByText('놓으면 미리 볼 수 있어요')).toBeTruthy();
    // 안내는 원래 내용 위에 겹친다. 내용을 빼지 않아야 끌고 나간 것을 놓치지 않고 포커스도 그대로다
    expect(button.isConnected).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(
      screen
        .getByText('놓으면 미리 볼 수 있어요')
        .closest('.pointer-events-none'),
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
    expect(screen.getByRole('button', { name: '파일 선택' })).toBeTruthy();
    expect(screen.queryByText('놓으면 미리 볼 수 있어요')).toBeNull();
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

    expect(screen.queryByText('놓으면 미리 볼 수 있어요')).toBeNull();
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
