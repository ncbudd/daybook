// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { visibleHeight } from '@/hooks/useVisibleHeight';
import { clampInto, keepInViewport } from './floating';

describe('clampInto', () => {
  it('leaves a box that fits where it is', () => {
    expect(clampInto(100, 400, 842, 12)).toBe(100);
  });
  it('moves a box that starts off the page (the unfolded phone) inside', () => {
    expect(clampInto(-15, 400, 842, 12)).toBe(12);
  });
  it('moves a box that ends off the page back by its overhang', () => {
    expect(clampInto(600, 400, 842, 12)).toBe(842 - 400 - 12);
  });
  it('keeps the start in view when the box is bigger than the page', () => {
    expect(clampInto(-40, 900, 842, 12)).toBe(12);
  });
});

describe('keepInViewport', () => {
  it('returns coordinates inside the viewport for a panel placed off its top-left corner', () => {
    const fn = keepInViewport(12).fn as (args: unknown) => { x: number; y: number };
    const placed = fn({ x: -15, y: -30, rects: { floating: { width: 400, height: 557 } } });
    expect(placed.x).toBe(12);
    expect(placed.y).toBe(12);
  });

  it('leaves the status bar and the gesture bar free', () => {
    const root = document.documentElement;
    root.style.setProperty('--safe-top', '43px');
    root.style.setProperty('--safe-bottom', '24px');
    try {
      const fn = keepInViewport(8).fn as (args: unknown) => { x: number; y: number };
      const place = (y: number, height = 200) => fn({ x: 20, y, rects: { floating: { width: 200, height } } }).y;
      expect(place(-30)).toBe(43 + 8);
      expect(place(300)).toBe(300);
      expect(place(5000)).toBe(window.innerHeight - 24 - 8 - 200);
    } finally {
      root.removeAttribute('style');
    }
  });
});

describe('visibleHeight', () => {
  const real = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  afterEach(() => {
    if (real) Object.defineProperty(window, 'visualViewport', real);
    else Reflect.deleteProperty(window, 'visualViewport');
  });
  const setViewport = (vv: { height: number; scale: number } | undefined) => Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });

  it('is the window height without a visual viewport', () => {
    setViewport(undefined);
    expect(visibleHeight()).toBe(window.innerHeight);
  });
  it('is what the on-screen keyboard leaves', () => {
    setViewport({ height: 97.4, scale: 1 });
    expect(visibleHeight()).toBe(97);
  });
  it('is the window height when the page is pinch-zoomed', () => {
    setViewport({ height: 300, scale: 2 });
    expect(visibleHeight()).toBe(window.innerHeight);
  });
});
