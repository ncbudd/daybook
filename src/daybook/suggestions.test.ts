import { describe, expect, it } from 'vitest';
import { placeList } from './Suggestions';

const field = (top: number, height = 40) => ({ top, bottom: top + height }) as DOMRect;

describe('placeList', () => {
  it('opens under the field when there is room', () => {
    expect(placeList(field(100), { top: 0, bottom: 800 }, 300)).toEqual({ above: false, maxHeight: 288 });
  });
  it('shrinks under the field when two suggestions still fit there', () => {
    expect(placeList(field(500), { top: 0, bottom: 800 }, 300)).toEqual({ above: false, maxHeight: 248 });
  });
  it('opens above a field low in a sheet or above the keyboard', () => {
    expect(placeList(field(700), { top: 0, bottom: 780 }, 300)).toEqual({ above: true, maxHeight: 288 });
  });
  it('keeps a short list under the field if it fits', () => {
    expect(placeList(field(700), { top: 0, bottom: 820 }, 60).above).toBe(false);
  });
});
