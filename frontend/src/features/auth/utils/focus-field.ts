/** 폼 안에서 name이 같은 입력으로 포커스를 옮긴다 (제출할 때 첫 오류 칸으로) */
export function focusField(form: HTMLFormElement | null, name: string): void {
  const element = form?.elements.namedItem(name);
  if (element instanceof HTMLElement) element.focus();
}
