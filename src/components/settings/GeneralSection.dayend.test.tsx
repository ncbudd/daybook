// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { GeneralSection } from './GeneralSection';

let root: Root | null = null;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  useSettings.setState(DEFAULT_SETTINGS);
});

describe('the end of the working day in Settings', () => {
  it('sits next to the start of the day, shows 6 PM by default, and changes the setting', () => {
    useSettings.setState({ ...DEFAULT_SETTINGS, language: 'en', timeFormat: '12h' });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(GeneralSection)));
    const end = document.querySelector<HTMLSelectElement>('#set-dayend')!;
    expect(document.querySelector('label[for="set-dayend"]')?.textContent).toBe('Working day ends');
    expect(end.value).toBe('18');
    expect(end.selectedOptions[0].textContent).toBe('6 PM');
    const options = [...end.options].map((o) => o.textContent);
    expect(options[0]).toBe('9 AM');
    expect(options.at(-1)).toBe('12 AM');
    const start = document.querySelector('#set-daystart')!;
    expect(start.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    flushSync(() => {
      end.value = '20';
      end.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(useSettings.getState().dayEndHour).toBe(20);
  });
});
