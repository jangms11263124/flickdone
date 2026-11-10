'use client';

import { Component, type ReactNode } from 'react';

type ItemBoundaryProps = {
  /** 그리다 오류가 나면 대신 보일 것. 이 안에서는 응답 값을 믿지 말고 문자열만 쓴다 */
  fallback: ReactNode;
  /** 이 값이 바뀌면(목록을 다시 받음) 다시 그려 본다 */
  resetKey: unknown;
  children: ReactNode;
};

/**
 * 목록 한 줄을 그리다 오류가 나면(응답 칸이 빠지는 등) 그 줄만 fallback으로 바꾸고 나머지 목록은 지킨다 (S15P31D110-310).
 * 화면 전체 오류 화면(app/(customer)/error.tsx)까지 올라가지 않게 08 목록의 줄 · 카드를 감싼다
 */
export class ItemBoundary extends Component<
  ItemBoundaryProps,
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous: ItemBoundaryProps) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
