// @vitest-environment jsdom
// "Move all" on the Overdue heading: every overdue task goes to today or tomorrow at once, with one Undo.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseObject } from '@/lib/ical/parse';
import { readTask } from '@/lib/ical/tasks';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { TasksPanel } from './TasksPanel';

const calendar = (id: string, readOnly = false): Calendar => ({ id: `local|${id}`, accountId: 'local', remoteId: id, name: id, color: '#2d772a', components: ['VTODO'], readOnly, visible: true, order: 0 });
const HOME = calendar('home');
const WORK = calendar('work');
const SHARED = calendar('shared', true);

// Monday 9 November 2026, 2:30 PM.
const NOW = new Date(2026, 10, 9, 14, 30);
const real = useData.getState().applyOps;
let root: Root | null = null;

const todo = (cal: Calendar, uid: string, ...lines: string[]) => ({
  url: `${cal.remoteId}/${uid}.ics`,
  etag: '1',
  calendarId: cal.id,
  data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', `UID:${uid}`, `SUMMARY:${uid}`, ...lines, 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n'),
});
const OBJECTS = [
  todo(HOME, 'rent', 'DUE;VALUE=DATE:20261105'),
  todo(HOME, 'call', 'DUE:20261109T100000'),
  todo(HOME, 'evening', 'DUE:20261108T190000'),
  todo(HOME, 'today', 'DUE;VALUE=DATE:20261109'),
  todo(HOME, 'later', 'DUE;VALUE=DATE:20261112'),
  todo(HOME, 'finished', 'DUE;VALUE=DATE:20261101', 'STATUS:COMPLETED'),
  todo(WORK, 'plants', 'DUE;VALUE=DATE:20261104', 'RRULE:FREQ=WEEKLY'),
  todo(SHARED, 'theirs', 'DUE;VALUE=DATE:20261103'),
];

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  useSettings.setState({ tasksPanelOpen: true, tasksSmartList: 'today', tasksSort: 'date' });
  const objects: Record<string, Record<string, (typeof OBJECTS)[number]>> = {};
  for (const o of OBJECTS) (objects[o.calendarId] ??= {})[o.url] = o;
  useData.setState({
    calendars: [HOME, WORK, SHARED],
    objects,
    // Keeps what is written, as the store does.
    applyOps: ((ops: { type: string; url: string; data: string }[]) => {
      const next = structuredClone(useData.getState().objects);
      for (const op of ops) for (const cal of Object.values(next)) if (cal[op.url]) cal[op.url] = { ...cal[op.url], data: op.data, etag: `${cal[op.url].etag}+` };
      useData.setState({ objects: next });
      return Promise.resolve(ops.map((o) => o.url));
    }) as never,
  });
  useUi.setState({ toasts: [] });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  vi.useRealTimers();
  useData.setState({ calendars: [], objects: {}, applyOps: real });
});

const show = () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(h(TasksPanel)));
};
const moveAll = () => document.querySelector<HTMLElement>('[aria-label="Move all overdue tasks"]');
const pick = async (label: string) => {
  await act(async () => moveAll()!.click());
  const item = [...document.querySelectorAll<HTMLElement>('[role^=menuitem]')].find((x) => x.textContent?.includes(label))!;
  await act(async () => item.click());
};
const due = (cal: Calendar, uid: string) => {
  const task = readTask(parseObject(useData.getState().objects[cal.id][`${cal.remoteId}/${uid}.ics`])!)!;
  return [task.due!.getDate(), task.dueAllDay ? 'day' : task.due!.getHours(), !!task.rrule];
};

describe('moving all overdue tasks', () => {
  it('puts them all on today, and leaves the others alone', async () => {
    show();
    await pick('To today');
    expect(due(HOME, 'rent')).toEqual([9, 'day', false]);
    // Its time has passed: today without a time, not overdue again.
    expect(due(HOME, 'call')).toEqual([9, 'day', false]);
    expect(due(HOME, 'evening')).toEqual([9, 19, false]);
    // A repeating one goes on repeating.
    expect(due(WORK, 'plants')).toEqual([9, 'day', true]);
    expect(due(HOME, 'later')).toEqual([12, 'day', false]);
    expect(due(HOME, 'finished')).toEqual([1, 'day', false]);
    // Read-only: it stays, and is no longer offered.
    expect(due(SHARED, 'theirs')).toEqual([3, 'day', false]);
    expect(moveAll()).toBeNull();
    expect(useUi.getState().toasts.at(-1)?.message).toBe('4 tasks moved to today');
  });

  it('keeps every time of day on tomorrow, and one Undo puts them all back', async () => {
    show();
    await pick('To tomorrow');
    expect(due(HOME, 'call')).toEqual([10, 10, false]);
    expect(due(HOME, 'rent')).toEqual([10, 'day', false]);
    const toast = useUi.getState().toasts.at(-1)!;
    expect(toast.message).toBe('4 tasks moved to tomorrow');
    await act(async () => void (await toast.action!.run()));
    expect(due(HOME, 'call')).toEqual([9, 10, false]);
    expect(due(HOME, 'rent')).toEqual([5, 'day', false]);
    expect(due(WORK, 'plants')).toEqual([4, 'day', true]);
  });

  it('moves only the list on screen, and says so in the singular', async () => {
    show();
    // The list menu in the panel's title.
    await act(async () => [...document.querySelectorAll<HTMLElement>('button[aria-haspopup]')].find((b) => b.textContent?.includes('All lists'))!.click());
    await act(async () => [...document.querySelectorAll<HTMLElement>('[role^=menuitem]')].find((x) => x.textContent?.includes('work'))!.click());
    await pick('To today');
    expect(due(WORK, 'plants')).toEqual([9, 'day', true]);
    expect(due(HOME, 'rent')).toEqual([5, 'day', false]);
    expect(useUi.getState().toasts.at(-1)?.message).toBe('1 task moved to today');
  });
});
