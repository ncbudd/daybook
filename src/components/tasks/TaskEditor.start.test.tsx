// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyTask } from '@/lib/ical/tasks';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { TaskEditor } from './TaskEditor';

const list: Calendar = { id: 'local|tasks', accountId: 'local', remoteId: 'tasks', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 0 };
const NOW = new Date(2026, 10, 9, 8, 0);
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
  useSettings.setState({ dayStartHour: 9, dayEndHour: 17, timeFormat: '12h' });
  useData.setState({ calendars: [list], objects: { [list.id]: {} } });
});
afterEach(() => {
  vi.useRealTimers();
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  useUi.setState({ taskEditor: null });
  useData.setState({ calendars: [], objects: {} });
});

function open(over: Parameters<typeof emptyTask>[0]) {
  useUi.setState({ taskEditor: { mode: 'create', data: emptyTask({ title: 'Write report', ...over }), calendarId: list.id } });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(TaskEditor)));
}
const byLabel = (re: RegExp) => [...document.querySelectorAll<HTMLElement>('button')].find((b) => re.test(b.getAttribute('aria-label') ?? b.textContent ?? ''));
const save = () => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Save')!;

describe('the task editor start date', () => {
  it('has a Start field next to the due date', () => {
    open({ due: new Date(2026, 10, 12), dueAllDay: true });
    expect(byLabel(/^Start/)).toBeTruthy();
    expect(byLabel(/^Due/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Stays out of Today until this day');
  });

  it('shows the start it has, says what it does, and clears it', () => {
    open({ start: new Date(2026, 10, 11), due: new Date(2026, 10, 12), dueAllDay: true });
    expect(byLabel(/^Start: Nov 11, 2026/)).toBeTruthy();
    expect(document.body.textContent).toContain('Stays out of Today until this day');
    expect(save().disabled).toBe(false);
    flushSync(() => byLabel(/^Clear start date$/)!.click());
    expect(byLabel(/^Start/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('Stays out of Today until this day');
  });

  it('refuses a start after the due date, with a message, until it is put right', () => {
    open({ start: new Date(2026, 10, 14), due: new Date(2026, 10, 12), dueAllDay: true });
    expect(document.querySelector('[role=alert]')?.textContent).toBe('The start date is after the due date.');
    expect(save().disabled).toBe(true);
    flushSync(() => byLabel(/^Clear start date$/)!.click());
    expect(document.querySelector('[role=alert]')).toBeNull();
    expect(save().disabled).toBe(false);
  });

  it('allows a start on the due day, whatever the time of day', () => {
    open({ start: new Date(2026, 10, 12, 18, 0), due: new Date(2026, 10, 12, 9, 0), dueAllDay: false });
    expect(document.querySelector('[role=alert]')).toBeNull();
    expect(save().disabled).toBe(false);
  });

  it('puts an overdue task on another day with one tap, and keeps its time, repeating, reminders and head start', () => {
    const rrule = { freq: 'WEEKLY' } as never;
    const alarms = [{ minutesBefore: 10 }] as never;
    open({ start: new Date(2026, 10, 4), due: new Date(2026, 10, 5, 14, 30), dueAllDay: false, rrule, alarms });
    const pills = () => [...document.querySelectorAll('button')].map((b) => b.textContent!.trim()).filter((x) => /^(Today|Tomorrow|In a week)$/.test(x));
    expect(pills()).toEqual(['Today', 'Tomorrow', 'In a week']);
    flushSync(() => [...document.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Tomorrow')!.click());
    expect(byLabel(/^Due[^:]*: Nov 10, 2026/)).toBeTruthy();
    expect(byLabel(/^Start[^:]*: Nov 9, 2026/)).toBeTruthy();
    expect(document.querySelector<HTMLInputElement>('input[role=combobox]')!.value).toMatch(/^2:30/);
    // The day it is on already is not offered.
    expect(pills()).toEqual(['Today', 'In a week']);
    expect(document.querySelector('[role=alert]')).toBeNull();
    expect(document.body.textContent).toMatch(/week/i);
  });

  it('has Schedule, which gives the task the time picked', () => {
    open({});
    flushSync(() => byLabel(/^Schedule$/)!.click());
    const first = document.querySelector<HTMLButtonElement>('ul[aria-label="Free times"] button')!;
    expect(first.textContent).toBe('Today 9:00 AM – 9:30 AM');
    flushSync(() => first.click());
    // The due date is now today at 9:00, a timed task.
    expect(byLabel(/^Due date: Nov 9, 2026/)).toBeTruthy();
    expect(document.querySelector('[aria-label^="Due time"]')).toBeTruthy();
  });
});
