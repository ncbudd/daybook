// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { TasksPanel } from './TasksPanel';

const list: Calendar = { id: 'local|tasks', accountId: 'local', remoteId: 'tasks', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 0 };

// "Now" is Monday 9 November 2026, 2:30 PM.
const NOW = new Date(2026, 10, 9, 14, 30);
const ymd = (n: number) => {
  const d = new Date(2026, 10, 9 + n);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};

interface T {
  title: string;
  due?: number;
  start?: number;
  done?: string;
}
const todo = (i: number, t: T) => ({
  url: `t${i}.ics`,
  etag: '1',
  calendarId: list.id,
  data: [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VTODO',
    `UID:u${i}`,
    `SUMMARY:${t.title}`,
    ...(t.due !== undefined ? [`DUE;VALUE=DATE:${ymd(t.due)}`] : []),
    ...(t.start !== undefined ? [`DTSTART;VALUE=DATE:${ymd(t.start)}`] : []),
    ...(t.done ? ['STATUS:COMPLETED', `COMPLETED:${t.done}`] : []),
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n'),
});

let root: Root | null = null;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  useData.setState({ calendars: [], objects: {} });
});

function show(tasks: T[], smartList: 'today' | 'upcoming' | 'anytime' | 'done' = 'today') {
  useSettings.setState({ tasksPanelOpen: true, tasksSmartList: smartList, tasksSort: 'date' });
  const objects = tasks.map((t, i) => todo(i, t));
  useData.setState({ calendars: [list], objects: { [list.id]: Object.fromEntries(objects.map((o) => [o.url, o])) } });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(TasksPanel)));
}
const text = () => document.body.textContent ?? '';
const segment = (name: RegExp) => [...document.querySelectorAll<HTMLButtonElement>('[role=group] button')].find((b) => name.test(b.getAttribute('aria-label') ?? ''))!;
const click = (el: Element) => flushSync(() => (el as HTMLElement).click());
const headings = () => [...document.querySelectorAll('section > div > button:first-child')].map((b) => b.textContent);

describe('the tasks panel lists', () => {
  it('shows four lists with the number of tasks in each, and Today first by default', () => {
    show([{ title: 'Pay rent', due: 0 }, { title: 'Late', due: -2 }, { title: 'Next week', due: 6 }, { title: 'Someday' }, { title: 'Defer', start: 3 }, { title: 'Done one', done: '20261108T100000Z' }]);
    const names = [...document.querySelectorAll('[role=group] button')].map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(['Today: 2', 'Upcoming: 2', 'Anytime: 1', 'Done']);
    expect(segment(/^Today/).getAttribute('aria-pressed')).toBe('true');
    expect(text()).toContain('Pay rent');
    expect(text()).toContain('Late');
    expect(text()).not.toContain('Next week');
    expect(text()).not.toContain('Someday');
    expect(headings().map((x) => x?.replace(/\d+$/, ''))).toEqual(['Overdue', 'Today']);
  });

  it('keeps a task whose start date has not come out of Today, and shows it in Upcoming with its start', () => {
    show([{ title: 'Deferred', due: 0, start: 2 }, { title: 'Ready', start: -1 }]);
    expect(text()).not.toContain('Deferred');
    expect(text()).toContain('Ready');
    expect(headings().map((x) => x?.replace(/\d+$/, ''))).toEqual(['Ready to start']);
    click(segment(/^Upcoming/));
    expect(text()).toContain('Deferred');
    expect(text()).toContain('Starts Nov 11');
    expect(useSettings.getState().tasksSmartList).toBe('upcoming');
  });

  it('says where a quickly added task went when that is another list', async () => {
    const { applyOps } = useData.getState();
    useData.setState({ applyOps: (() => Promise.resolve([])) as never });
    useUi.setState({ toasts: [] });
    try {
      show([], 'upcoming');
      const add = async (title: string) => {
        const input = document.querySelector<HTMLInputElement>('input[placeholder^="Add a task"]')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, title);
        flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
        flushSync(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
        input.form?.requestSubmit();
        await new Promise((r) => setTimeout(r, 0));
        return useUi.getState().toasts.at(-1)?.message;
      };
      expect(await add('Buy paint')).toBe('Added to Anytime');
      useUi.setState({ toasts: [] });
      expect(await add('Buy paint tomorrow')).toBeUndefined();
    } finally {
      useData.setState({ applyOps });
    }
  });

  it('saves the reminder of a quickly added task', async () => {
    const { applyOps } = useData.getState();
    const written: string[] = [];
    useData.setState({ applyOps: ((ops: { data: string }[]) => Promise.resolve(written.push(...ops.map((op) => op.data)) && [])) as never });
    try {
      show([], 'upcoming');
      const input = document.querySelector<HTMLInputElement>('input[placeholder^="Add a task"]')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Bins out 2030-05-06 9:38pm !10m');
      flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
      input.form!.requestSubmit();
      await new Promise((r) => setTimeout(r, 0));
      expect(written).toHaveLength(1);
      expect(written[0]).toMatch(/^SUMMARY:Bins out\r?$/m);
      expect(written[0]).toMatch(/^DUE;TZID=[^:]+:20300506T213800\r?$/m);
      expect(written[0]).toMatch(/^TRIGGER;RELATED=END:-PT10M\r?$/m);
    } finally {
      useData.setState({ applyOps });
    }
  });

  it('reads #list and repeat phrases in the add line, keeping unknown #names in the title and keeping quickParse behavior', async () => {
    const { applyOps } = useData.getState();
    const opsLog: { calendarId: string; data: string }[] = [];
    const home: Calendar = { id: 'local|home', accountId: 'local', remoteId: 'home', name: 'Home', color: '#b45309', components: ['VTODO'], readOnly: false, visible: true, order: 1 };
    useData.setState({ applyOps: ((ops: { calendarId: string; data: string }[]) => Promise.resolve(opsLog.push(...ops) && [])) as never });
    try {
      useSettings.setState({ tasksPanelOpen: true, tasksSmartList: 'anytime', tasksSort: 'date', defaultTaskListId: list.id });
      useData.setState({ calendars: [list, home], objects: { [list.id]: {}, [home.id]: {} } });
      root = createRoot(document.body.appendChild(document.createElement('div')));
      flushSync(() => root!.render(h(TasksPanel)));

      const submitLine = async (value: string) => {
        const input = document.querySelector<HTMLInputElement>('[data-task-add]')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        flushSync(() => input.dispatchEvent(new Event('input', { bubbles: true })));
        input.form!.requestSubmit();
        await new Promise((r) => setTimeout(r, 0));
      };

      await submitLine('Water plants every tue and thu until dec 20 #home');
      expect(opsLog[0].calendarId).toBe(home.id);
      expect(opsLog[0].data).toMatch(/^SUMMARY:Water plants\r?$/m);
      expect(opsLog[0].data).toMatch(/^DUE;VALUE=DATE:20261110\r?$/m);
      expect(opsLog[0].data).toMatch(/^RRULE:FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20261220\r?$/m);

      // Unknown #name stays in the title because there is no preview.
      await submitLine('Fix bug #nope');
      expect(opsLog[1].calendarId).toBe(list.id);
      expect(opsLog[1].data).toMatch(/^SUMMARY:Fix bug #nope\r?$/m);

      // No parseQuickEvent fallback: bare time without a day stays in the title.
      await submitLine('Call clinic 3pm');
      expect(opsLog[2].data).toMatch(/^SUMMARY:Call clinic 3pm\r?$/m);
      expect(opsLog[2].data).not.toMatch(/^DUE/m);
    } finally {
      useData.setState({ applyOps });
    }
  });

  it('remembers the list chosen in the settings', () => {
    show([{ title: 'Someday' }], 'anytime');
    expect(segment(/^Anytime/).getAttribute('aria-pressed')).toBe('true');
    expect(text()).toContain('Someday');
    click(segment(/^Today/));
    expect(useSettings.getState().tasksSmartList).toBe('today');
    expect(text()).toContain('Nothing for today. Enjoy your day!');
  });

  it('falls back to Today for a stored choice that is not a list', () => {
    show([{ title: 'Pay rent', due: 0 }]);
    flushSync(() => useSettings.setState({ tasksSmartList: 'bogus' as never }));
    expect(segment(/^Today/).getAttribute('aria-pressed')).toBe('true');
    expect(text()).toContain('Pay rent');
  });

  it('groups Done by the day the tasks were completed, newest first', () => {
    show(
      [
        { title: 'This morning', done: '20261109T080000' },
        { title: 'Yesterday noon', done: '20261108T120000' },
        { title: 'Last week', done: '20261102T120000' },
      ],
      'done',
    );
    // Each heading ends with its count (1): "Monday, Nov 2" + "1".
    expect(headings()).toEqual(['Today1', 'Yesterday1', 'Monday, Nov 21']);
    expect(text().indexOf('This morning')).toBeLessThan(text().indexOf('Yesterday noon'));
    expect(text().indexOf('Yesterday noon')).toBeLessThan(text().indexOf('Last week'));
  });

  it('sorts a list by the choice in the sort menu', () => {
    show([{ title: 'Zebra', due: 0 }, { title: 'Apple', due: 0 }, { title: 'Mango', due: 0 }]);
    const sort = document.querySelector<HTMLButtonElement>('button[aria-label^="Sort"]')!;
    expect(sort.getAttribute('aria-label')).toBe('Sort: Date');
    flushSync(() => useSettings.setState({ tasksSort: 'title' }));
    const order = [...document.querySelectorAll('button')].map((e) => e.textContent ?? '');
    expect(order.findIndex((x) => x.includes('Apple'))).toBeLessThan(order.findIndex((x) => x.includes('Mango')));
    expect(order.findIndex((x) => x.includes('Mango'))).toBeLessThan(order.findIndex((x) => x.includes('Zebra')));
    expect(document.querySelector('button[aria-label^="Sort"]')!.getAttribute('aria-label')).toBe('Sort: Title');
  });

  it('has no sort control on the Done tab, where the order is always newest first', () => {
    show([{ title: 'Finished', done: '20261109T100000Z' }], 'done');
    expect(document.body.textContent).toContain('Finished');
    expect(document.querySelector('button[aria-label^="Sort"]')).toBeNull();
    flushSync(() => useSettings.setState({ tasksSmartList: 'today' }));
    expect(document.querySelector('button[aria-label^="Sort"]')).not.toBeNull();
  });

  it('shows a subtask due today as a task of its own when its parent has no date', () => {
    const parent = todo(0, { title: 'Project' });
    const child = todo(1, { title: 'Call the bank', due: 0 });
    child.data = child.data.replace('SUMMARY:Call the bank', 'SUMMARY:Call the bank\r\nRELATED-TO:u0');
    useSettings.setState({ tasksPanelOpen: true, tasksSmartList: 'today', tasksSort: 'date' });
    useData.setState({ calendars: [list], objects: { [list.id]: { [parent.url]: parent, [child.url]: child } } });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(TasksPanel)));
    expect(text()).toContain('Call the bank');
    expect(text()).not.toContain('Project');
  });
});
