// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFormatter } from '@/hooks/useFormat';
import { useSettings } from '@/store/settings';
import { DateField, TimeField } from './DateTimeFields';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  useSettings.setState({ timeFormat: '24h' });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

describe('the date and time fields for assistive technology', () => {
  it('names a date button with its value, not only its label', () => {
    act(() => root!.render(h(DateField, { label: 'From', value: new Date(2026, 11, 9), onChange: () => {} })));
    expect(document.querySelector('button')!.getAttribute('aria-label')).toBe(`From: ${makeFormatter('en', '24h').date(new Date(2026, 11, 9), { day: 'numeric', month: 'short', year: 'numeric' })}`);
  });

  it('names an empty date button by its label alone', () => {
    act(() => root!.render(h(DateField, { label: 'Due', onChange: () => {} })));
    expect(document.querySelector('button')!.getAttribute('aria-label')).toBe('Due');
  });

  it('stays on the month paged to when the form around it is drawn again', () => {
    for (const value of [undefined, new Date(2026, 9, 20)]) {
      const draw = () => act(() => root!.render(h(DateField, { label: 'Due', value: value && new Date(value), onChange: () => {} })));
      draw();
      act(() => document.querySelector('button')!.click());
      const month = () => document.querySelector('.capitalize')!.textContent;
      const first = month();
      act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!.click());
      const next = month();
      expect(next).not.toBe(first);
      draw();
      expect(month()).toBe(next);
      act(() => root!.unmount());
      document.body.innerHTML = '';
      root = createRoot(document.body.appendChild(document.createElement('div')));
    }
  });

  it('takes a colon and am/pm on a phone keypad, and points at the highlighted time', () => {
    act(() => root!.render(h(TimeField, { label: 'Start', value: new Date(2026, 11, 9, 9, 0), onChange: () => {} })));
    const input = document.querySelector('input')!;
    expect(input.getAttribute('inputmode')).toBe('text');
    act(() => input.focus());
    const list = document.querySelector('[role="listbox"]')!;
    expect(input.getAttribute('aria-controls')).toBe(list.id);
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    const active = input.getAttribute('aria-activedescendant');
    expect(active).toBeTruthy();
    expect(document.getElementById(active!)!.getAttribute('role')).toBe('option');
  });

  it('steps from a time between two half hours, set or typed, to the ones beside it', () => {
    act(() => root!.render(h(TimeField, { label: 'Start', value: new Date(2026, 11, 9, 10, 15), onChange: () => {} })));
    const input = document.querySelector('input')!;
    const press = (key: string) => act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    const highlighted = () => document.getElementById(input.getAttribute('aria-activedescendant') ?? '')?.textContent;
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    act(() => input.focus());
    press('ArrowDown');
    expect(highlighted()).toBe('10:30');
    type('14:10');
    press('ArrowUp');
    expect(highlighted()).toBe('14:00');
    type('14:10');
    press('ArrowDown');
    expect(highlighted()).toBe('14:30');
  });

  it('does not crash on ArrowDown/ArrowUp/Enter when start is >= 23:30 and options are empty', () => {
    const onChange = vi.fn();
    act(() =>
      root!.render(
        h(TimeField, {
          label: 'End',
          value: new Date(2026, 11, 9, 23, 45),
          from: new Date(2026, 11, 9, 23, 30),
          onChange,
        }),
      ),
    );
    const input = document.querySelector('input')!;
    act(() => input.focus());
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })));
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(onChange).not.toHaveBeenCalled();
  });
});
