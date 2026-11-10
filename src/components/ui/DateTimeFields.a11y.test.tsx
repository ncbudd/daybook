// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
  useSettings.setState({ language: 'en', timeFormat: '24h' });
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
});
