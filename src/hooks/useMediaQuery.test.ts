import { describe, expect, it } from 'vitest';
import { NARROW_QUERY } from './useMediaQuery';

/** Evaluates the one kind of query the layout breakpoints use: `(max-width: Npx)`. */
const matches = (query: string, width: number) => width <= Number(/max-width:\s*([\d.]+)px/.exec(query)![1]);

describe('The sidebar breakpoint', () => {
  it('gives an unfolded foldable (842) and wider the sidebar, and keeps the drawer below 840', () => {
    expect(matches(NARROW_QUERY, 842)).toBe(false);
    expect(matches(NARROW_QUERY, 840)).toBe(false);
    expect(matches(NARROW_QUERY, 1280)).toBe(false);
    expect(matches(NARROW_QUERY, 839)).toBe(true);
    expect(matches(NARROW_QUERY, 800)).toBe(true);
    expect(matches(NARROW_QUERY, 412)).toBe(true);
  });
});
