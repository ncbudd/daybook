// @vitest-environment jsdom
// The + button of a phone puts a new event on the day in view, as the N key and the template beside it do.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { LOCAL_ACCOUNT_ID, useData, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { Fab } from './Fab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const calendar: Calendar = { id: 'local|personal', accountId: LOCAL_ACCOUNT_ID, remoteId: 'personal', name: 'Personal', color: '#2d772a', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
let root: Root | null = null;

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: query.includes('max-width'), media: query, addEventListener() {}, removeEventListener() {} }) });
  useSettings.setState({ ...DEFAULT_SETTINGS, fabAction: 'menu' });
  useData.setState({ calendars: [calendar] });
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useUi.setState({ eventEditor: null, view: 'week' });
});

async function newEvent() {
  root = createRoot(document.getElementById('root')!);
  await act(async () => root!.render(h(Fab)));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-haspopup]')!.click());
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === 'New event')!.click());
  return useUi.getState().eventEditor!.data.start;
}

it('starts on the day in view', async () => {
  const day = new Date(2027, 2, 9);
  useUi.setState({ view: 'day', date: day });
  expect((await newEvent()).toDateString()).toBe(day.toDateString());
});

it('starts at the next half hour from the month', async () => {
  useUi.setState({ view: 'month', date: new Date(2027, 2, 9) });
  const start = await newEvent();
  expect(start.getTime()).toBeGreaterThan(Date.now());
  expect(start.getTime() - Date.now()).toBeLessThanOrEqual(31 * 60_000);
});
