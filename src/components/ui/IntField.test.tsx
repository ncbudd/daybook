// @vitest-environment jsdom
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IntField } from './IntField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let changes: number[] = [];

beforeEach(() => {
  changes = [];
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function Holder({ start, min, max }: { start: number; min: number; max?: number }) {
  const [v, setV] = useState(start);
  return h(IntField, {
    value: v,
    min,
    max,
    onChange: (n: number) => {
      changes.push(n);
      setV(n);
    },
  });
}

function render(start: number, min = 1, max?: number) {
  root = createRoot(document.getElementById('root')!);
  act(() => root!.render(h(Holder, { start, min, max })));
  return document.querySelector('input')!;
}

function type(input: HTMLInputElement, text: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('IntField', () => {
  it('can be emptied and retyped (Every 1 week -> 2 weeks)', () => {
    const input = render(1);
    type(input, '');
    expect(input.value).toBe('');
    expect(changes).toEqual([]);
    type(input, '2');
    expect(input.value).toBe('2');
    expect(changes).toEqual([2]);
  });

  it('puts the last valid value back when left empty or too small', () => {
    const input = render(3);
    type(input, '');
    act(() => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(input.value).toBe('3');
    type(input, '0');
    expect(changes).toEqual([]);
    act(() => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(input.value).toBe('3');
  });

  it('caps at max', () => {
    const input = render(1, 1, 999);
    type(input, '1500');
    expect(changes).toEqual([999]);
    act(() => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(input.value).toBe('999');
  });

  it('allows 0 when min is 0', () => {
    const input = render(5, 0);
    type(input, '');
    type(input, '0');
    expect(changes).toEqual([0]);
  });
});
