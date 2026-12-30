// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTaskIcs, emptyTask, readTask } from '@/lib/ical/tasks';
import { parseObject } from '@/lib/ical/parse';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { clearTagsCache } from '@/daybook/tags';
import { TaskEditor } from './TaskEditor';

const list: Calendar = {
  id: 'local|tasks',
  accountId: 'local',
  remoteId: 'tasks',
  name: 'Tasks',
  color: '#2d772a',
  components: ['VTODO'],
  readOnly: false,
  visible: true,
  order: 0,
};

let root: Root | null = null;
const applyOps = vi.fn(async () => ['local://tasks/t1.ics']);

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
  useSettings.setState({ dayStartHour: 9, dayEndHour: 17, timeFormat: '12h' });
  useData.setState({ calendars: [list], objects: { [list.id]: {} }, applyOps });
  useUi.setState({ taskEditor: null, confirmPrompt: null, toasts: [] });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  useUi.setState({ taskEditor: null, confirmPrompt: null });
  useData.setState({ calendars: [], objects: {} });
  clearTagsCache();
});

function renderEditor() {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(TaskEditor)));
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

describe('TaskEditor tags', () => {
  it('places the Tags row right after notes, and opening without changes is not dirty', () => {
    useUi.setState({ taskEditor: { mode: 'create', calendarId: list.id, data: emptyTask({ title: 'Buy supplies', categories: ['errands'] }) } });
    renderEditor();
    const notes = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Notes"]')!;
    const tags = tagInput();
    expect(notes.compareDocumentPosition(tags) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('button[aria-label="Remove tag errands"]')).toBeTruthy();

    // Closing without changes does not open a discard prompt.
    act(() => cancelButton().click());
    expect(useUi.getState().confirmPrompt).toBeNull();
    expect(useUi.getState().taskEditor).toBeNull();
  });

  it('removes the last tag and saves an empty categories list', async () => {
    const initial = emptyTask({ uid: 't1', title: 'File forms', categories: ['work'] });
    const ics = createTaskIcs(initial);
    const raw = { url: 'local://tasks/t1.ics', etag: '"1"', calendarId: list.id, data: ics };
    useData.setState({ objects: { [list.id]: { [raw.url]: raw } }, applyOps });
    const task = readTask(parseObject(raw)!)!;
    useUi.setState({ taskEditor: { mode: 'edit', calendarId: list.id, objectUrl: raw.url, data: { ...task }, opened: ics } });
    renderEditor();

    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Remove tag work"]')!.click());
    await act(async () => {
      saveButton().click();
      await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    });
    const [ops] = applyOps.mock.calls[0] as unknown as [{ data: string }[]];
    expect(ops[0].data).not.toContain('CATEGORIES');
  });

  it('includes a half-typed tag on Save and on Ctrl+Enter', async () => {
    useUi.setState({ taskEditor: { mode: 'create', calendarId: list.id, data: emptyTask({ title: 'Pack', categories: ['travel'] }) } });
    renderEditor();
    type(tagInput(), 'urgent');
    await act(async () => {
      tagInput().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      saveButton().click();
      await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    });
    const [ops1] = applyOps.mock.calls[0] as unknown as [{ data: string }[]];
    expect(ops1[0].data).toContain('CATEGORIES:travel,urgent');

    applyOps.mockClear();
    act(() => root!.unmount());
    document.body.innerHTML = '';
    useUi.setState({ taskEditor: { mode: 'create', calendarId: list.id, data: emptyTask({ title: 'Check list' }) } });
    renderEditor();
    type(tagInput(), 'home');
    await act(async () => {
      tagInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 15));
      await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    });
    const [ops2] = applyOps.mock.calls[0] as unknown as [{ data: string }[]];
    expect(ops2[0].data).toContain('CATEGORIES:home');
  });

  it('closes only tag suggestions on Escape, leaving the editor open', () => {
    const existing = { url: 'local://tasks/old.ics', etag: '"1"', calendarId: list.id, data: createTaskIcs(emptyTask({ uid: 'old', title: 'Old', categories: ['finance'] })) };
    useData.setState({ objects: { [list.id]: { [existing.url]: existing } }, applyOps });
    useUi.setState({ taskEditor: { mode: 'create', calendarId: list.id, data: emptyTask({ title: 'Budget' }) } });
    renderEditor();

    act(() => tagInput().focus());
    act(() => void tagInput().dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    type(tagInput(), 'fin');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(1);

    act(() => void tagInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(useUi.getState().taskEditor).not.toBeNull();
  });
});
