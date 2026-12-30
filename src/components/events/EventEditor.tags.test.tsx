// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs, eventDataFor, expandEvent } from '@/lib/ical/events';
import { parseObject } from '@/lib/ical/parse';
import type { EventData } from '@/lib/ical/types';
import { LOCAL_ACCOUNT_ID, useData, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { clearTagsCache } from '@/daybook/tags';
import { EventEditor } from './EventEditor';

const CAL_ID = 'local|personal';
const cal: Calendar = {
  id: CAL_ID,
  accountId: LOCAL_ACCOUNT_ID,
  remoteId: 'personal',
  name: 'Personal',
  color: '#2d772a',
  components: ['VEVENT'],
  readOnly: false,
  visible: true,
  order: 0,
};

let root: Root | null = null;
const applyOps = vi.fn(async () => ['local://personal/e1.ics']);

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  clearTagsCache();
  applyOps.mockClear();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  useSettings.setState({ ...DEFAULT_SETTINGS, defaultCalendarId: CAL_ID });
  useData.setState({
    accounts: [{ id: LOCAL_ACCOUNT_ID, kind: 'local', name: 'On this device', useProxy: false }],
    calendars: [cal],
    objects: { [CAL_ID]: {} },
    applyOps,
  });
  useUi.setState({ eventEditor: null, confirmPrompt: null, scopePrompt: null, toasts: [] });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  useUi.setState({ eventEditor: null, confirmPrompt: null, scopePrompt: null });
  useData.setState({ calendars: [], objects: {} });
  clearTagsCache();
});

const event = (over: Partial<EventData> = {}): EventData => ({
  uid: 'ev-1',
  title: 'Planning',
  description: '',
  location: '',
  start: new Date(2026, 9, 14, 9),
  end: new Date(2026, 9, 14, 10),
  allDay: false,
  timezone: 'Europe/Berlin',
  alarms: [],
  busy: true,
  attendees: [],
  categories: [],
  ...over,
});

function renderEditor() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  flushSync(() => root!.render(h(EventEditor)));
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const tagInput = () => document.querySelector<HTMLInputElement>('input[aria-label="Tags"]')!;
const saveButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Save')!;
const cancelButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Cancel')!;

describe('EventEditor tags', () => {
  it('uses Tags label and Add a tag hint, and opening without changes is not dirty', () => {
    const data = event({ categories: ['work', 'x'.repeat(75)] });
    useUi.setState({ eventEditor: { mode: 'create', calendarId: CAL_ID, data } });
    renderEditor();
    expect(tagInput()).toBeTruthy();
    expect(document.querySelector('input[aria-label="Categories"]')).toBeNull();
    expect(document.querySelector('button[aria-label="Remove tag work"]')).toBeTruthy();

    // Closing without changes does not trigger the discard confirmation prompt.
    act(() => cancelButton().click());
    expect(useUi.getState().confirmPrompt).toBeNull();
    expect(useUi.getState().eventEditor).toBeNull();
  });

  it('shows Add a tag placeholder when empty and saves an empty list when the last tag is removed', async () => {
    const initial = event({ categories: ['work'] });
    const ics = createEventIcs(initial);
    const raw = { url: 'local://personal/ev-1.ics', etag: '"1"', calendarId: CAL_ID, data: ics };
    useData.setState({ objects: { [CAL_ID]: { [raw.url]: raw } }, applyOps });
    const parsed = parseObject(raw)!;
    const occ = expandEvent(parsed, new Date(2026, 9, 1), new Date(2026, 10, 1))[0];
    useUi.setState({ eventEditor: { mode: 'edit', calendarId: CAL_ID, occurrence: occ, data: eventDataFor(parsed, occ), opened: ics } });
    renderEditor();

    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Remove tag work"]')!.click());
    expect(tagInput().placeholder).toBe('Add a tag');

    await act(async () => {
      saveButton().click();
      await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    });
    const [ops] = applyOps.mock.calls[0] as unknown as [{ data: string }[]];
    expect(ops[0].data).not.toContain('CATEGORIES');
  });

  it('includes a half-typed tag on blur-then-Save and on Ctrl+Enter', async () => {
    useUi.setState({ eventEditor: { mode: 'create', calendarId: CAL_ID, data: event({ categories: ['work'] }) } });
    renderEditor();
    type(tagInput(), 'urgent');
    // Simulate real browser order (blur before click) inside one tick.
    await act(async () => {
      tagInput().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      saveButton().click();
      await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    });
    const [ops1] = applyOps.mock.calls[0] as unknown as [{ data: string }[]];
    expect(ops1[0].data).toContain('CATEGORIES:work,urgent');

    // Reopen and test Ctrl+Enter with a half-typed tag.
    applyOps.mockClear();
    act(() => root!.unmount());
    document.body.innerHTML = '';
    useUi.setState({ eventEditor: { mode: 'create', calendarId: CAL_ID, data: event({ categories: [] }) } });
    renderEditor();
    type(tagInput(), 'travel');
    await act(async () => {
      tagInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 15));
      await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    });
    const [ops2] = applyOps.mock.calls[0] as unknown as [{ data: string }[]];
    expect(ops2[0].data).toContain('CATEGORIES:travel');
  });

  it('closes only the tag suggestions on Escape, leaving the editor open', () => {
    const existing = { url: 'local://personal/old.ics', etag: '"1"', calendarId: CAL_ID, data: createEventIcs(event({ uid: 'old', categories: ['workshop'] })) };
    useData.setState({ objects: { [CAL_ID]: { [existing.url]: existing } }, applyOps });
    useUi.setState({ eventEditor: { mode: 'create', calendarId: CAL_ID, data: event() } });
    renderEditor();

    act(() => tagInput().focus());
    act(() => void tagInput().dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    type(tagInput(), 'work');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);

    act(() => void tagInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(useUi.getState().eventEditor).not.toBeNull();
  });
});
