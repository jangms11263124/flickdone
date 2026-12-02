'use client';

import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import {
  loaderParticles,
  loaderStageSeconds,
  mobileLoaderParticles,
  particlePosition,
} from '../utils/loader-particles';

/** 허공의 별 입자가 정사면체 · 정육면체 · 구로 모인다. 진행 안내는 옆 문구가 맡는다. */
export function ShapeLoader({ className }: Readonly<{ className?: string }>) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;

    const motion = globalThis.matchMedia('(prefers-reduced-motion: reduce)');
    const compact = globalThis.matchMedia(
      '(max-width: 767px), (pointer: coarse)',
    );
    let frame = 0;
    let elapsed = 0;
    let lastTime = 0;
    let lastDraw = 0;
    let visible = true;
    let color = getComputedStyle(canvas).color;

    function draw() {
      if (!canvas || !context) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        compact.matches ? 1.5 : 2,
      );
      const pixelsWide = Math.round(width * ratio);
      const pixelsHigh = Math.round(height * ratio);
      if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
        canvas.width = pixelsWide;
        canvas.height = pixelsHigh;
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = color;
      context.shadowColor = color;
      const time = motion.matches ? loaderStageSeconds / 2 : elapsed;
      const angle = motion.matches ? 0.55 : time * 0.48 + 0.55;
      const float = motion.matches ? 0 : Math.sin(time * 2.1) * 0.035;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const scale = Math.min(width / 5.6, height / 3.8);
      const particles = compact.matches
        ? mobileLoaderParticles
        : loaderParticles;
      for (const particle of particles) {
        const [x, y, z] = particlePosition(particle, time);
        const rx = x * cos + z * sin;
        const rz = z * cos - x * sin;
        const projectedY = y * 0.96 - rz * 0.28 + float;
        const depth = rz * 0.96 + y * 0.28;
        const perspective = 4 / (4 - depth);
        // 모든 별의 색이 같아 알파 합성 순서가 결과를 바꾸지 않는다. 깊이 정렬은 필요 없다.
        context.globalAlpha =
          (0.55 + ((depth + 1.8) / 3.6) * 0.4) * particle.brightness;
        context.shadowBlur = !compact.matches && particle.glow ? 5 : 0;
        context.beginPath();
        context.arc(
          width / 2 + rx * scale * perspective,
          height / 2 - projectedY * scale * perspective,
          particle.size * perspective,
          0,
          Math.PI * 2,
        );
        context.fill();
      }
      context.globalAlpha = 1;
      context.shadowBlur = 0;
    }

    function tick(now: number) {
      if (lastTime) elapsed += (now - lastTime) / 1000;
      lastTime = now;
      const interval = 1000 / 30;
      if (!compact.matches || now - lastDraw >= interval) {
        draw();
        lastDraw = now - ((now - lastDraw) % interval);
      }
      frame = requestAnimationFrame(tick);
    }

    function restart() {
      cancelAnimationFrame(frame);
      lastTime = 0;
      lastDraw = 0;
      draw();
      if (!motion.matches && !document.hidden && visible) {
        frame = requestAnimationFrame(tick);
      }
    }

    const resize = new ResizeObserver(restart);
    resize.observe(canvas);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      restart();
    });
    intersection.observe(canvas);
    const theme = new MutationObserver(() => {
      color = getComputedStyle(canvas).color;
      draw();
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    motion.addEventListener('change', restart);
    compact.addEventListener('change', restart);
    document.addEventListener('visibilitychange', restart);
    restart();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      intersection.disconnect();
      theme.disconnect();
      motion.removeEventListener('change', restart);
      compact.removeEventListener('change', restart);
      document.removeEventListener('visibilitychange', restart);
    };
  }, []);

  return (
    <canvas // NOSONAR: canvas는 포커스를 받지 않는 장식 요소라 aria-hidden이 맞다(오탐)
      ref={ref}
      aria-hidden="true"
      data-shape-loader=""
      className={cn(
        'pointer-events-none h-44 w-64 max-w-full text-primary',
        className,
      )}
    />
  );
}
