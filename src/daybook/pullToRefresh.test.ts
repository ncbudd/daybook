// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { PULL_TRIGGER, pullDistance, scrolledAbove } from './PullToRefresh';

describe('pull to refresh', () => {
  it('follows the finger with resistance, up to a limit', () => {
    expect(pullDistance(-20)).toBe(0);
    expect(pullDistance(22)).toBeCloseTo(10);
    expect(pullDistance(PULL_TRIGGER * 2.2)).toBeCloseTo(PULL_TRIGGER);
    expect(pullDistance(10000)).toBe(96);
  });

  it('only starts where nothing above the finger is scrolled down', () => {
    document.body.innerHTML = '<main id="m"><div id="list"><p id="row">x</p></div></main>';
    const main = document.getElementById('m')!;
    const list = document.getElementById('list')!;
    const row = document.getElementById('row')!;
    expect(scrolledAbove(row, main)).toBe(false);
    Object.defineProperty(list, 'scrollTop', { value: 120, configurable: true });
    expect(scrolledAbove(row, main)).toBe(true);
  });
});
