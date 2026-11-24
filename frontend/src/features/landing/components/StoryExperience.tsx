'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import Link from 'next/link';
import { Landmark } from 'lucide-react';

import { FlickdoneLogo } from '@/components/layout/flickdone-logo';

import type { SceneResult } from './ChamberScene';
import { InstagramIcon, LinkedInIcon, OrinuIcon } from './FooterIcons';
import styles from './StoryExperience.module.css';

const QUOTE_START = '/quote/new';
const MUSEUM = '/tactilemuseum';
// 푸터 링크는 오리누 회사 사이트 푸터와 같다(그 사이트 메뉴 열은 이 서비스와 무관해 뺐다)
// 사이트마다 로고를 앞에 둔다 (S15P31D110-431)
const COMPANY_LINKS = [
  { label: 'orinu.ai', href: 'https://orinu.ai', icon: OrinuIcon },
  {
    label: 'LinkedIn',
    href: 'https://www.linkedin.com/company/orinu-ai/',
    icon: LinkedInIcon,
  },
  {
    label: 'Instagram',
    href: 'https://www.instagram.com/orinu.ai/',
    icon: InstagramIcon,
  },
];
const POLICY_LINKS = [
  { label: '개인정보처리방침', href: 'https://orinu.org/ko/privacy' },
  { label: '이용약관', href: 'https://orinu.org/ko/terms' },
  { label: '접근성 선언', href: 'https://orinu.org/ko/accessibility' },
];

const SHOTS = [
  {
    title: '상상에서\n실물까지',
    copy: '한 방울의 레진에서 시작되는 새로운 가능성.\n오리누와 아이디어가 완성되는 순간을 만나보세요.',
    label: '시작',
    p: 0,
  },
  {
    title: '더 가까이\n가능성의 안으로',
    copy: '차분하게 준비된 레진과 정밀한 움직임.\n새로운 형태를 만들기 위한 여정이 시작됩니다.',
    label: '준비',
    p: 0.25,
  },
  {
    title: '한 층씩\n더 선명하게',
    copy: '플랫폼이 내려가면 제작의 여정이 시작됩니다.\n작은 디테일이 하나의 형태를 이룹니다.',
    label: '출력',
    p: 0.45,
  },
  {
    title: '설계가\n현실이 되는 순간',
    copy: '곡면의 흐름부터 안쪽의 빈 공간까지.\n화면 속 형태를 실물로 만나보세요.',
    label: '완성',
    p: 0.66,
  },
  {
    title: '오롯이 남은\n당신의 아이디어',
    copy: '장비 너머에 있는 것은, 만들고 싶었던 형태.\n이제 결과물에 집중해 보세요.',
    label: '발견',
    p: 0.83,
  },
  {
    title: '다음 형태는\n당신의 차례',
    copy: '시제품, 제품 목업, 그리고 새로운 조형물.\n만들고 싶은 아이디어를 파일로 들려주세요.',
    label: '가능성',
    p: 1,
  },
];
const ChamberScene = dynamic(() => import('./ChamberScene'), { ssr: false });
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const smooth = (n: number) => {
  n = clamp(n);
  return n * n * (3 - 2 * n);
};
const between = (p: number, a: number, b: number) => smooth((p - a) / (b - a));
// 장면 n은 진행도가 CHAPTER_ENDS[n] 아래일 때. 모두 넘으면 마지막 장면(5)
const CHAPTER_ENDS = [0.18, 0.36, 0.55, 0.74, 0.94];
const chapterAt = (p: number) => {
  const index = CHAPTER_ENDS.findIndex((end) => p < end);
  return index === -1 ? CHAPTER_ENDS.length : index;
};
// 문구는 0.82부터 잠시 사라졌다가 0.94부터 끝 장면 문구로 다시 나타난다
const copyOpacityAt = (p: number) => {
  if (p < 0.82) return 1;
  if (p < 0.94) return 1 - between(p, 0.82, 0.86);
  return between(p, 0.94, 0.97);
};
// 휠 deltaMode: 0은 픽셀, 1은 줄(16px), 2는 화면 한 장
const wheelUnit = (deltaMode: number) => {
  if (deltaMode === 1) return 16;
  if (deltaMode === 2) return window.innerHeight;
  return 1;
};
// 각 장면이 화면에 오는 문서 스크롤 위치. 장면(SHOTS) 수만큼 있어 비지 않는다.
// 그래서 마지막 위치는 ys.at(-1)!로 읽는다(at은 undefined를 포함한 타입을 돌려줘 단언이 필요, 빼면 TS2532 등)
const stopsY = (section: HTMLElement | null, stage: HTMLElement | null) => {
  if (!section) return null;
  const top = section.getBoundingClientRect().top + window.scrollY,
    run = section.offsetHeight - (stage?.offsetHeight ?? window.innerHeight);
  return SHOTS.map((s) => Math.round(top + run * s.p));
};
const scrollMotion = (): ScrollBehavior =>
  matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';

export function StoryExperience() {
  const section = useRef<HTMLElement>(null),
    stage = useRef<HTMLDivElement>(null),
    progress = useRef(0),
    meter = useRef<HTMLSpanElement>(null),
    shown = useRef({ chapter: 0, moving: false });
  const updateDeviceOpacity = useCallback((opacity: number) => {
    stage.current?.style.setProperty('--device-opacity', String(opacity));
  }, []);
  const [chapter, setChapter] = useState(0),
    [moving, setMoving] = useState(false),
    [sceneStatus, setSceneStatus] = useState<SceneResult | 'loading'>(
      'loading',
    );
  useEffect(() => {
    // sync: 스크롤·크기 바꿈 이벤트에서만 true. 처음 한 번은 effect 안이라 flushSync를 쓸 수 없다
    const update = (sync: boolean) => {
      const el = section.current;
      if (!el) return;
      const p = clamp(
        -el.getBoundingClientRect().top /
          Math.max(
            1,
            el.offsetHeight -
              (stage.current?.offsetHeight ?? window.innerHeight),
          ),
      );
      progress.current = p;
      const copyOpacity = copyOpacityAt(p);
      const nextChapter = chapterAt(p),
        nextMoving = copyOpacity < 0.05;
      // 문구는 스크롤한 그 프레임에 바로 바꾼다. 미루면 링크로 맨 위에 올라왔을 때
      // 한 프레임 동안 끝 장면 문구가 비친다.
      if (
        nextChapter !== shown.current.chapter ||
        nextMoving !== shown.current.moving
      ) {
        shown.current = { chapter: nextChapter, moving: nextMoving };
        const apply = () => {
          setChapter(nextChapter);
          setMoving(nextMoving);
        };
        if (sync) flushSync(apply);
        else apply();
      }
      stage.current?.style.setProperty('--copy-opacity', String(copyOpacity));
      if (meter.current) meter.current.style.transform = `scaleX(${p})`;
    };
    const onScroll = () => update(true);
    update(false);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);
  // 여정 구간에서는 휠·스와이프·키 한 번에 장면 하나씩 넘긴다.
  // 첫 장면 위, 마지막 장면 아래는 평소처럼 스크롤된다.
  useEffect(() => {
    const stops = () => stopsY(section.current, stage.current);
    let lockUntil = 0,
      lastWheel = 0,
      prevWheel = 0,
      pushed = 0,
      wheelDirection: 1 | -1 = 1,
      wheelTarget: number | null = null,
      wheelPosition = 0,
      wheelVelocity = 0,
      wheelFrameTime = 0,
      wheelFrame = 0,
      stepped = false,
      touchY: number | null = null,
      touchFree = false,
      fromBelow = false,
      settleTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    // dir 쪽으로 넘어갈 장면 위치. 여정 밖이면 null(평소 스크롤).
    // reach는 이번 입력이 그냥 스크롤했을 때 움직일 거리.
    const targetFor = (dir: 1 | -1, reach: number, y = window.scrollY) => {
      const ys = stops();
      if (!ys) return null;
      const first = ys[0],
        last = ys.at(-1)!; // NOSONAR: stopsY 설명 참고
      if (dir > 0)
        return y < first - 2 || y >= last - 2
          ? null
          : (ys.find((v) => v > y + 2) ?? null);
      if (y <= first + 2) return null;
      // 아래 안내에서 올라오다 여정에 닿으면 마지막 장면에 먼저 멈춘다.
      if (y > last + 2) return y - reach <= last + 2 ? last : null;
      return [...ys].reverse().find((v) => v < y - 2) ?? null;
    };
    const jump = (top: number) => {
      stepped = true;
      if (performance.now() < lockUntil) return;
      lockUntil = performance.now() + 700;
      window.scrollTo({ top, behavior: scrollMotion() });
    };
    // 임계 감쇠로 속도를 유지하며 목적지만 바꾼다. 장면마다 smooth 스크롤을
    // 다시 시작하면 감속·재출발이 반복되어 연속 입력도 걸리는 느낌이 난다.
    const animateWheel = (now: number) => {
      if (wheelTarget === null) return;
      const dt = Math.min((now - wheelFrameTime) / 1000, 0.05);
      wheelFrameTime = now;
      const offset = wheelPosition - wheelTarget,
        decay = Math.exp(-10 * dt),
        change = (wheelVelocity + 10 * offset) * dt,
        next = wheelTarget + (offset + change) * decay,
        distance = Math.max(
          -3200 * dt,
          Math.min(3200 * dt, next - wheelPosition),
        );
      wheelVelocity =
        Math.abs(next - wheelPosition) > 3200 * dt
          ? distance / dt
          : (wheelVelocity - 10 * change) * decay;
      wheelPosition += distance;
      if (
        Math.abs(wheelTarget - wheelPosition) < 0.5 &&
        Math.abs(wheelVelocity) < 5
      ) {
        window.scrollTo({ top: wheelTarget, behavior: 'instant' });
        wheelTarget = null;
        wheelVelocity = 0;
        wheelFrame = 0;
        pushed = 0;
        return;
      }
      window.scrollTo({ top: wheelPosition, behavior: 'instant' });
      wheelFrame = globalThis.requestAnimationFrame(animateWheel);
    };
    const moveWheel = (top: number) => {
      stepped = true;
      if (scrollMotion() === 'instant') {
        cancelWheel();
        window.scrollTo({ top, behavior: 'instant' });
        return;
      }
      if (wheelTarget === null) {
        wheelPosition = window.scrollY;
        wheelVelocity = 0;
        wheelFrameTime = performance.now();
        wheelFrame = globalThis.requestAnimationFrame(animateWheel);
      }
      wheelTarget = top;
    };
    const cancelWheel = () => {
      wheelTarget = null;
      wheelVelocity = 0;
      pushed = 0;
      lockUntil = 0;
      globalThis.cancelAnimationFrame(wheelFrame);
      wheelFrame = 0;
    };
    const exitTarget = (top: number, last: number) =>
      Math.max(
        last,
        Math.min(
          top,
          document.documentElement.scrollHeight - window.innerHeight,
        ),
      );
    // 휠 입력 한 번을 읽어 손짓 상태를 갱신한다.
    const readWheel = (e: WheelEvent) => {
      const now = performance.now(),
        amount = Math.abs(e.deltaY * wheelUnit(e.deltaMode));
      // 160ms 넘게 쉬면 새 손짓으로 본다.
      const dir: 1 | -1 = e.deltaY > 0 ? 1 : -1;
      if (now - lastWheel > 160 || dir !== wheelDirection) {
        stepped = false;
        prevWheel = 0;
        pushed = 0;
      }
      wheelDirection = dir;
      // 트랙패드 관성은 값이 점점 작아진다. 손을 뗀 뒤 남은 움직임으로 장면을 더 넘기지 않는다.
      const coasting =
        amount < prevWheel || (amount === prevWheel && amount < 40);
      lastWheel = now;
      prevWheel = amount;
      return { now, dir, amount, coasting };
    };
    // 관성이 아닌 입력을 쌓아 다음 장면으로 넘길 만큼(100) 밀었는지.
    const pushedEnough = (amount: number, coasting: boolean) => {
      if (coasting) return false;
      pushed += amount;
      return pushed >= 100;
    };
    // 도착 전에 목적지를 늘려 장면 경계에서 감속하지 않게 한다.
    // 현재 위치에서 최대 두 장면까지만 앞서가 손을 뗀 뒤 길게 밀리지 않는다.
    const steerWheel = (
      target: number,
      dir: 1 | -1,
      amount: number,
      coasting: boolean,
    ) => {
      const ys = stops();
      const last = ys?.at(-1);
      // 06에서 계속 굴리면 같은 속도로 안내 영역에 진입한다. 밖으로 나온
      // 뒤에는 실제 휠 거리(관성 포함)만 더해 일반 스크롤로 자연스럽게 잇는다.
      if (last !== undefined && target > last) {
        moveWheel(exitTarget(target + dir * amount, last));
        return;
      }
      if (!pushedEnough(amount, coasting)) return;
      const next = targetFor(dir, 0);
      if ((target - window.scrollY) * dir < 0) {
        if (next !== null) moveWheel(next);
      } else if (next === target) {
        const farther = targetFor(dir, 0, target);
        if (farther !== null) moveWheel(farther);
        else if (dir > 0 && last !== undefined)
          moveWheel(exitTarget(target + amount, last));
      }
      pushed = 0;
    };
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || !e.deltaY || Math.abs(e.deltaY) < Math.abs(e.deltaX))
        return;
      const { now, dir, amount, coasting } = readWheel(e);
      if (wheelTarget !== null) {
        e.preventDefault();
        steerWheel(wheelTarget, dir, amount, coasting);
        return;
      }
      const busy = now < lockUntil,
        top = targetFor(dir, amount);
      if (top === null) {
        // 06으로 넘긴 손짓의 남은 움직임은 삼켜 06에 머문다. 계속 굴리면 아래로 내려간다.
        if (stepped && (busy || coasting)) e.preventDefault();
        return;
      }
      e.preventDefault();
      if (busy) {
        pushed = 0;
        return;
      }
      // 계속 굴리는 중이면 앞 장면으로 다 옮겨 간 뒤 다음 장면으로 이어 넘긴다.
      if (stepped && !pushedEnough(amount, coasting)) return;
      pushed = 0;
      moveWheel(top);
    };
    const onTouchStart = (e: TouchEvent) => {
      cancelWheel();
      touchY = e.touches[0].clientY;
      stepped = false;
      const ys = stops();
      // 여정 아래에서 시작한 손짓은 브라우저 스크롤에 맡기되, 여정에 들어오면 06에서 멈춘다(holdAtLast).
      touchFree = !ys || window.scrollY > ys.at(-1)! + 2; // NOSONAR
      fromBelow = !!ys && touchFree;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (touchY === null || touchFree || e.touches.length > 1) return;
      if (stepped) return e.preventDefault();
      const dy = touchY - e.touches[0].clientY;
      // 10px 전에는 탭일 수 있어 아무것도 하지 않는다(브라우저도 아직 스크롤 전).
      if (Math.abs(dy) < 10) return;
      const top = targetFor(dy > 0 ? 1 : -1, 0);
      if (top === null) return;
      e.preventDefault();
      if (Math.abs(dy) >= 40) jump(top);
    };
    const onTouchEnd = () => {
      touchY = null;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest('input, textarea, select, [contenteditable="true"]'))
        return;
      if (e.key === ' ' && el?.closest('button, a')) return;
      const down =
        e.key === 'ArrowDown' ||
        e.key === 'PageDown' ||
        (e.key === ' ' && !e.shiftKey);
      const up = e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === ' ';
      if (!down && !up) return;
      const top = targetFor(down ? 1 : -1, window.innerHeight);
      if (top === null) return;
      e.preventDefault();
      cancelWheel();
      stepped = false;
      jump(top);
    };
    // 아래 안내에서 시작한 스와이프(손을 뗀 뒤 관성 포함)가 여정에 들어오면 06에 붙잡아 둔다.
    // 스크롤 중인 touchmove는 막을 수 없어(cancelable=false) 스크롤 위치를 06으로 되돌린다.
    // 문구가 06으로 그려지도록 진행도 계산(bubble 단계 scroll)보다 먼저 돈다(capture).
    const holdAtLast = () => {
      if (!fromBelow) return;
      const ys = stops();
      if (!ys) return;
      const last = ys.at(-1)!; // NOSONAR: stopsY 설명 참고
      if (window.scrollY >= last - 2) return;
      stepped = true;
      window.scrollTo({ top: last, behavior: 'instant' });
    };
    // 스크롤바를 끌거나 관성으로 장면 사이에 멈추면 가장 가까운 장면에 맞춘다.
    const settle = () => {
      if (wheelTarget !== null) return;
      // 손을 뗀 뒤 스크롤이 끝나면 아래에서 올라온 손짓도 끝난 것이다.
      if (touchY === null) fromBelow = false;
      const ys = stops();
      if (!ys || touchY !== null) return;
      const y = window.scrollY;
      if (y <= ys[0] + 2 || y >= ys.at(-1)! - 2) return; // NOSONAR
      const near = ys.reduce(
        (a, b) => (Math.abs(b - y) < Math.abs(a - y) ? b : a),
        ys[0],
      );
      if (Math.abs(near - y) > 2)
        window.scrollTo({ top: near, behavior: scrollMotion() });
    };
    const onScroll = () => {
      globalThis.clearTimeout(settleTimer);
      settleTimer = globalThis.setTimeout(settle, 180);
    };
    const hasScrollEnd = 'onscrollend' in window;
    window.addEventListener('wheel', onWheel, { passive: false });
    globalThis.addEventListener('touchstart', onTouchStart, { passive: true });
    globalThis.addEventListener('touchmove', onTouchMove, { passive: false });
    globalThis.addEventListener('touchend', onTouchEnd);
    globalThis.addEventListener('touchcancel', onTouchEnd);
    globalThis.addEventListener('keydown', onKey);
    globalThis.addEventListener('pointerdown', cancelWheel);
    window.addEventListener('scroll', holdAtLast, {
      capture: true,
      passive: true,
    });
    if (hasScrollEnd) window.addEventListener('scrollend', settle);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      globalThis.clearTimeout(settleTimer);
      globalThis.cancelAnimationFrame(wheelFrame);
      window.removeEventListener('wheel', onWheel);
      globalThis.removeEventListener('touchstart', onTouchStart);
      globalThis.removeEventListener('touchmove', onTouchMove);
      globalThis.removeEventListener('touchend', onTouchEnd);
      globalThis.removeEventListener('touchcancel', onTouchEnd);
      globalThis.removeEventListener('keydown', onKey);
      globalThis.removeEventListener('pointerdown', cancelWheel);
      window.removeEventListener('scroll', holdAtLast, { capture: true });
      window.removeEventListener('scrollend', settle);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  const go = (index: number) => {
    const ys = stopsY(section.current, stage.current);
    if (ys) window.scrollTo({ top: ys[index], behavior: scrollMotion() });
  };
  const shot = SHOTS[chapter],
    finish = chapter === 5;
  return (
    <div className={styles.page}>
      <a className={styles.skip} href="#make">
        서비스 안내로 건너뛰기
      </a>
      <header className={styles.header}>
        <a href="#top" className={styles.logoLink} aria-label="flickdone 홈">
          <FlickdoneLogo className={styles.logo} />
        </a>
        <nav aria-label="주 메뉴">
          <Link className={styles.quoteButton} href={QUOTE_START}>
            견적 시작하기 <span aria-hidden="true">↗</span>
          </Link>
        </nav>
      </header>
      <main id="top">
        <section
          ref={section}
          className={styles.journey}
          id="journey"
          aria-label="스크롤로 만나는 레진 출력의 여정"
        >
          <div ref={stage} className={styles.stage}>
            <ChamberScene
              progress={progress}
              onReady={setSceneStatus}
              onDeviceOpacity={updateDeviceOpacity}
            />
            <div className={styles.cinemaShade} aria-hidden="true" />
            <div
              className={`${styles.story} ${finish ? styles.finish : ''}`}
              key={chapter}
              inert={moving}
              aria-hidden={moving || undefined}
            >
              {chapter === 0 ? <h1>{shot.title}</h1> : <h2>{shot.title}</h2>}
              <p className={styles.description}>{shot.copy}</p>
              {chapter >= 4 && (
                <Link className={styles.primary} href={QUOTE_START}>
                  내 아이디어로 시작하기 <span aria-hidden="true">↗</span>
                </Link>
              )}
            </div>
            {sceneStatus === 'loading' && (
              <div className={styles.loading}>
                <i /> 장면을 준비하고 있습니다
              </div>
            )}
            {sceneStatus === 'unsupported' && (
              <output className={styles.error}>
                이 브라우저에서는 3D 장면을 표시할 수 없습니다.
              </output>
            )}
            {sceneStatus === 'failed' && (
              <div className={styles.error}>
                {'장면을 불러오지 못했습니다.'}
                <button onClick={() => location.reload()}>다시 불러오기</button>
              </div>
            )}
            <div className={styles.stageBottom}>
              <nav aria-label="장면 선택" className={styles.sceneNav}>
                {SHOTS.map((s, i) => (
                  <button
                    key={s.label}
                    aria-pressed={chapter === i}
                    className={chapter === i ? styles.current : ''}
                    onClick={() => go(i)}
                  >
                    <span>0{i + 1}</span>
                    <span>{s.label}</span>
                  </button>
                ))}
              </nav>
            </div>
            <div className={styles.progress}>
              <span ref={meter} />
            </div>
          </div>
        </section>
        <section id="make" className={styles.make}>
          <div className={styles.sectionIntro}>
            <h2>
              파일 속 가능성을
              <br />
              <span>실물로 확인하세요</span>
            </h2>
            <div>
              아이디어를 검증하는 시제품부터
              <br />
              새로운 형태를 탐색하는 조형물까지.
            </div>
          </div>
          <div className={styles.materialGrid}>
            <figure className={styles.objectCard}>
              <Image
                src="/landing/05-object.png"
                alt="곡면과 중앙의 빈 공간이 이어지는 무광 회색 조형물"
                width={1670}
                height={942}
                unoptimized
              />
            </figure>
            <div className={styles.detailList}>
              <article>
                <span>01</span>
                <div>
                  <h3>형태를 검증하는 시제품</h3>
                  <p>
                    화면에서 확인하기 어려운 곡면과 비율을 실물로 살펴보세요.
                  </p>
                </div>
              </article>
              <article>
                <span>02</span>
                <div>
                  <h3>용도에 맞춘 제작 조건</h3>
                  <p>원하는 재질과 수량, 후처리 요청을 함께 정리합니다.</p>
                </div>
              </article>
              <article>
                <span>03</span>
                <div>
                  <h3>파일 하나로 시작하는 과정</h3>
                  <p>
                    STL·OBJ 파일과 아이디어를 준비하면 제작 상담을 시작할 수
                    있습니다.
                  </p>
                </div>
              </article>
            </div>
          </div>
        </section>
        <section
          id="process"
          className={styles.process}
          aria-labelledby="process-title"
        >
          <div className={styles.processIntro}>
            <p className={styles.processEyebrow}>이용 방법</p>
            <h2 id="process-title">
              아이디어 다음의 단계
              <br />
              <span>어렵지 않도록</span>
            </h2>
            <p>파일 준비부터 주문 확인까지, 실제 화면으로 살펴보세요.</p>
          </div>
          <ol className={styles.processSteps}>
            {[
              {
                number: '01',
                title: '파일 올리기',
                description:
                  '준비한 STL·OBJ 파일을 끌어다 놓으세요. 모델이 없다면 AI 대화로 만들고 싶은 모양을 설명해도 좋아요.',
                image: '01-upload',
                alt: '모델 준비 화면의 파일 선택 영역과 AI 대화 입력창',
              },
              {
                number: '02',
                title: '조건 확인하기',
                description:
                  '3D 미리보기로 모델을 살펴보고 재질, 수량, 후처리를 골라주세요. 선택한 조건에 맞는 예상 금액과 납기를 확인할 수 있어요.',
                image: '02-conditions',
                alt: '3D 모델 미리보기 옆에서 재질, 수량, 후처리를 고르고 예상 금액을 확인하는 제작 조건 화면',
              },
              {
                number: '03',
                title: '주문하고 진행 확인하기',
                description:
                  '견적과 제작 시 주의사항을 확인한 뒤 주문해주세요. 주문이 접수되면 결제 안내와 제작 진행 상황을 한곳에서 확인할 수 있어요.',
                image: '03-order',
                alt: '주문했어요 안내와 주문 금액, 입금 안내, 진행 상황이 표시된 주문 접수 화면',
              },
            ].map((step) => (
              <li key={step.number} className={styles.processStep}>
                <div className={styles.processCopy}>
                  <span className={styles.processNumber}>{step.number}</span>
                  <h3>{step.title}</h3>
                  <p>{step.description}</p>
                </div>
                <div className={styles.processScreenshot}>
                  <Image
                    src={`/landing/process/${step.image}.png`}
                    alt={step.alt}
                    width={2160}
                    height={1500}
                    sizes="(max-width: 759px) calc(100vw - 44px), (max-width: 1300px) 30vw, 392px"
                  />
                </div>
              </li>
            ))}
          </ol>
          <p className={styles.processNote}>
            이해를 돕기 위한 예시 화면입니다. 실제 금액과 납기는 제작 조건에
            따라 달라집니다.
          </p>
        </section>
        <section className={styles.cta}>
          <h2>
            다음 출력물은
            <br />
            당신의 아이디어
          </h2>
          <Link className={styles.primary} href={QUOTE_START}>
            견적 시작하기 <span aria-hidden="true">↗</span>
          </Link>
        </section>
      </main>
      <footer className={styles.footer}>
        <div className={styles.footerTop}>
          <div className={styles.footerBrand}>
            <a
              href="#top"
              className={styles.logoLink}
              aria-label="flickdone 맨 위로"
            >
              <FlickdoneLogo className={styles.footerLogo} />
            </a>
            <p>아이디어에서 실물까지.</p>
            <ul className={styles.footerLinks} aria-label="오리누 채널">
              {COMPANY_LINKS.map(({ label, href, icon: Icon }) => (
                <li key={href}>
                  <a href={href}>
                    <Icon />
                    {label} <span aria-hidden="true">↗</span>
                  </a>
                </li>
              ))}
            </ul>
            {/* 같은 서비스 안의 공개 촉각 미술관. 회사 채널과 성격이 달라 따로 두고 미술관 베이지로 칠한다 */}
            <Link className={styles.museumLink} href={MUSEUM}>
              <Landmark size={16} aria-hidden="true" />
              촉각 미술관
            </Link>
          </div>
          <section
            className={styles.footerVisit}
            aria-labelledby="footer-visit"
          >
            <h2 id="footer-visit">찾아오는 길</h2>
            <address>
              경기도 화성시 동탄첨단산업1로 57, 511호
              <br />
              (영천동, 화성시 창업지원 플랫폼 플러스)
            </address>
            <p className={styles.footerNote}>
              입차 시 인터폰을 누르고 오리누 방문을 말씀해 주세요. 주차비는
              무료입니다.
            </p>
            <a href="https://naver.me/GypcRgYX">
              주차 안내 지도 보기 <span aria-hidden="true">↗</span>
            </a>
          </section>
          <section
            className={styles.footerCompany}
            aria-labelledby="footer-company"
          >
            <h2 id="footer-company">사업자 정보</h2>
            <dl>
              <dt>상호명</dt>
              <dd>오리누 주식회사</dd>
              <dt>대표자</dt>
              <dd>구본경</dd>
              <dt>사업자등록번호</dt>
              <dd>441-87-03378</dd>
            </dl>
          </section>
        </div>
        <div className={styles.footerBottom}>
          <small>© 2026 orinu Inc. All rights reserved.</small>
          <ul aria-label="정책">
            {POLICY_LINKS.map((link) => (
              <li key={link.href}>
                <a href={link.href}>{link.label}</a>
              </li>
            ))}
          </ul>
        </div>
      </footer>
    </div>
  );
}
