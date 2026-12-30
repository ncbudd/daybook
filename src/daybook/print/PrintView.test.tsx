// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import type { RawObject } from '@/lib/ical/parse';
import { createTaskIcs } from '@/lib/ical/tasks';
import type { EventData, TaskData } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { applyTheme, themeById } from '@/theme/themes';
import { useShortcuts } from '@/app/useShortcuts';
import { printCalendar } from './print';
import { PrintHost } from './PrintHost';
import { PrintView } from './PrintView';

let root: Root | null = null;

function cal(id: string, name: string, color: string, visible = true, components: Calendar['components'] = ['VEVENT', 'VTODO']): Calendar {
  return { id, accountId: 'local', name, color, components, readOnly: false, visible, order: 0 };
}

function rawEvent(calendarId: string, uid: string, over: Partial<EventData> & { title: string; start: Date; end: Date }): RawObject {
  const data: EventData = {
    uid,
    description: '',
    location: '',
    allDay: false,
    timezone: 'Europe/Berlin',
    alarms: [],
    busy: true,
    attendees: [],
    categories: [],
    ...over,
  };
  return { url: `/${calendarId}/${uid}.ics`, calendarId, etag: '1', data: createEventIcs(data) };
}

function rawTask(calendarId: string, uid: string, over: Partial<TaskData> & { title: string }): RawObject {
  const data: TaskData = {
    uid,
    description: '',
    dueAllDay: false,
    completed: false,
    status: 'NEEDS-ACTION',
    priority: 0,
    percent: 0,
    categories: [],
    alarms: [],
    ...over,
  };
  return { url: `/${calendarId}/${uid}.ics`, calendarId, etag: '1', data: createTaskIcs(data) };
}

function putObjects(items: RawObject[]) {
  const objects: Record<string, Record<string, RawObject>> = {};
  for (const item of items) {
    objects[item.calendarId] ??= {};
    objects[item.calendarId][item.url] = item;
  }
  useData.setState({ objects });
}

async function mountHost(load: () => Promise<typeof PrintView> = () => Promise.resolve(PrintView)) {
  const host = document.getElementById('root')!;
  root = createRoot(host);
  flushSync(() => root!.render(h(PrintHost, { load })));
  await vi.waitFor(() => {
    window.dispatchEvent(new Event('beforeprint'));
    expect(document.getElementById('print-root')).not.toBeNull();
  });
  window.dispatchEvent(new Event('afterprint'));
  expect(document.getElementById('print-root')).toBeNull();
}

function triggerBeforePrint(): HTMLElement {
  window.dispatchEvent(new Event('beforeprint'));
  const el = document.getElementById('print-root');
  if (!el) throw new Error('#print-root was not mounted synchronously on beforeprint');
  return el;
}

function triggerAfterPrint() {
  window.dispatchEvent(new Event('afterprint'));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  delete document.body.dataset.printing;
  useSettings.setState({
    ...DEFAULT_SETTINGS,
    weekStartsOn: 1,
    timeFormat: '24h',
    customDays: 4,
    showWeekends: true,
    showWeekNumbers: false,
    showTasksInCalendar: true,
    showCompletedTasks: true,
  });
  useData.setState({
    accounts: [],
    calendars: [cal('work', 'Work', '#1d6cd6'), cal('home', 'Home', '#1b8037'), cal('secret', 'Private', '#d12e2c', false)],
    objects: {},
  });
  useUi.setState({ view: 'month', date: new Date(2026, 11, 15), popover: null });
});

afterEach(() => {
  triggerAfterPrint();
  root?.unmount();
  root = null;
  delete document.body.dataset.printing;
  vi.restoreAllMocks();
});

describe('PrintHost lifecycle', () => {
  it('waits for the paper view when Print is chosen before it is there, and tries again after a failed load', async () => {
    const load = vi.fn<() => Promise<typeof PrintView>>(() => Promise.reject(new Error('offline')));
    root = createRoot(document.getElementById('root')!);
    flushSync(() => root!.render(h(PrintHost, { load })));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));

    let arrived = () => {};
    load.mockImplementation(() => new Promise((done) => (arrived = () => done(PrintView))));
    const paper: boolean[] = [];
    vi.spyOn(window, 'print').mockImplementation(() => {
      window.dispatchEvent(new Event('beforeprint'));
      paper.push(!!document.querySelector('#print-root h1'));
      window.dispatchEvent(new Event('afterprint'));
    });
    printCalendar();
    expect(load).toHaveBeenCalledTimes(2);
    expect(paper).toEqual([]);
    arrived();
    await vi.waitFor(() => expect(paper).toEqual([true]));
    // There now: printed at once.
    printCalendar();
    expect(paper).toEqual([true, true]);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('loads PrintView when idle, renders synchronously into #print-root on beforeprint, and removes it on afterprint', async () => {
    const load = vi.fn(() => Promise.resolve(PrintView));
    const host = document.getElementById('root')!;
    root = createRoot(host);
    flushSync(() => root!.render(h(PrintHost, { load })));
    // Not mounted until beforeprint.
    expect(document.getElementById('print-root')).toBeNull();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    // Wait a microtask for the resolved module to be stored.
    await Promise.resolve();

    const printRoot = triggerBeforePrint();
    expect(document.body.hasAttribute('data-printing')).toBe(true);
    expect(printRoot.parentElement).toBe(document.body);
    expect(printRoot.querySelector('h1')!.textContent).toBe('December 2026');

    triggerAfterPrint();
    expect(document.getElementById('print-root')).toBeNull();
    expect(document.body.hasAttribute('data-printing')).toBe(false);
  });

  it('prints cleanly even when an event popover and a dialog are open in document.body', async () => {
    putObjects([rawEvent('work', 'ev1', { title: 'Team sync', start: new Date(2026, 11, 15, 9, 0), end: new Date(2026, 11, 15, 10, 0) })]);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.textContent = 'Open dialog text';
    document.body.appendChild(dialog);
    const popover = document.createElement('div');
    popover.setAttribute('data-floating-ui-portal', '');
    popover.textContent = 'Open popover text';
    document.body.appendChild(popover);

    await mountHost();
    const printRoot = triggerBeforePrint();
    expect(document.body.hasAttribute('data-printing')).toBe(true);
    expect(printRoot.textContent).toContain('Team sync');
    expect(printRoot.textContent).not.toContain('Open dialog text');
    expect(printRoot.textContent).not.toContain('Open popover text');
  });
});

describe('PrintView layouts and data rules', () => {
  it('renders Month as a 7-column landscape table with multi-day events across a week end, no +more, tasks, hidden/cancelled/hidden-calendar filtering', async () => {
    useUi.setState({ view: 'month', date: new Date(2026, 11, 15) });
    useSettings.setState({ showWeekNumbers: true });
    putObjects([
      // Multi-day event spanning Saturday Dec 19 -> Monday Dec 21 (across the week boundary with Monday start).
      rawEvent('work', 'multi', { title: 'Winter retreat', start: new Date(2026, 11, 19, 0, 0), end: new Date(2026, 11, 22, 0, 0), allDay: true }),
      // Hidden event: must never print its real title.
      rawEvent('work', 'hidden', { title: 'Surprise party', location: 'Secret hall', description: 'Top secret note', hidden: true, start: new Date(2026, 11, 15, 18, 0), end: new Date(2026, 11, 15, 20, 0) }),
      // Cancelled event: must be struck through.
      rawEvent('work', 'cancel', { title: 'Old meeting', status: 'CANCELLED', start: new Date(2026, 11, 15, 11, 0), end: new Date(2026, 11, 15, 12, 0) }),
      // Event in hidden calendar: must not appear.
      rawEvent('secret', 'priv', { title: 'Invisible plan', start: new Date(2026, 11, 15, 13, 0), end: new Date(2026, 11, 15, 14, 0) }),
      // Many items on one day to ensure nothing is hidden behind "+N more".
      rawEvent('home', 'e1', { title: 'Item 1', start: new Date(2026, 11, 10, 8, 0), end: new Date(2026, 11, 10, 9, 0) }),
      rawEvent('home', 'e2', { title: 'Item 2', start: new Date(2026, 11, 10, 9, 0), end: new Date(2026, 11, 10, 10, 0) }),
      rawEvent('home', 'e3', { title: 'Item 3', start: new Date(2026, 11, 10, 10, 0), end: new Date(2026, 11, 10, 11, 0) }),
      rawEvent('home', 'e4', { title: 'Item 4', start: new Date(2026, 11, 10, 11, 0), end: new Date(2026, 11, 10, 12, 0) }),
      rawEvent('home', 'e5', { title: 'Item 5', start: new Date(2026, 11, 10, 12, 0), end: new Date(2026, 11, 10, 13, 0) }),
      rawEvent('home', 'e6', { title: 'Item 6', start: new Date(2026, 11, 10, 13, 0), end: new Date(2026, 11, 10, 14, 0) }),
      // Open and completed tasks.
      rawTask('home', 'open-task', { title: 'Buy groceries', due: new Date(2026, 11, 15, 0, 0), dueAllDay: true }),
      rawTask('home', 'done-task', { title: 'Submit form', due: new Date(2026, 11, 15, 16, 0), completed: true, status: 'COMPLETED' }),
      // Task in hidden calendar: must not appear.
      rawTask('secret', 'hidden-task', { title: 'Secret errand', due: new Date(2026, 11, 15, 0, 0), dueAllDay: true }),
    ]);

    await mountHost();
    const printRoot = triggerBeforePrint();

    expect(printRoot.querySelector('style[data-print-page]')!.textContent).toContain('size: landscape');
    expect(printRoot.querySelector('style[data-print-page]')!.textContent).toContain('margin: 12mm');

    // Header legend lists only visible calendars (Work, Home), not Private.
    const legend = printRoot.querySelector('[data-print-legend]')!;
    expect(legend.textContent).toContain('Work');
    expect(legend.textContent).toContain('Home');
    expect(legend.textContent).not.toContain('Private');

    // Real table with week number column + 7 weekday columns.
    const table = printRoot.querySelector('table')!;
    expect(table.querySelectorAll('thead th')).toHaveLength(8);
    expect(table.querySelectorAll('tbody tr').length).toBeGreaterThanOrEqual(5);

    // Multi-day event appears on Saturday, Sunday, AND Monday in the next row.
    expect(table.querySelector('[data-day="2026-12-19"]')!.textContent).toContain('Winter retreat');
    expect(table.querySelector('[data-day="2026-12-20"]')!.textContent).toContain('Winter retreat');
    expect(table.querySelector('[data-day="2026-12-21"]')!.textContent).toContain('Winter retreat');
    // Outside-month day (Nov 30) is marked outside.
    expect(table.querySelector('[data-day="2026-11-30"]')!.getAttribute('data-outside')).toBe('true');

    // All 6 items on Dec 10 are printed, nothing behind "+N more".
    const dec10 = table.querySelector('[data-day="2026-12-10"]')!.textContent!;
    for (let i = 1; i <= 6; i++) expect(dec10).toContain(`Item ${i}`);
    expect(dec10).not.toMatch(/\+\d+\s+more/i);

    // Dec 15 checks: hidden event masked, cancelled struck through, hidden calendar excluded, tasks rendered with boxes.
    const dec15 = table.querySelector('[data-day="2026-12-15"]')!;
    expect(dec15.textContent).toContain('Hidden event');
    expect(dec15.textContent).not.toContain('Surprise party');
    expect(dec15.textContent).not.toContain('Invisible plan');
    expect(dec15.textContent).not.toContain('Secret errand');
    expect(dec15.querySelector('.print-cancelled')!.textContent).toBe('Old meeting');
    expect(dec15.querySelector('[data-task-box="open"]')).not.toBeNull();
    expect(dec15.querySelector('[data-task-box="done"]')).not.toBeNull();
    expect(dec15.textContent).toContain('Buy groceries');
    expect(dec15.textContent).toContain('Submit form');
  });

  it('renders Week and 4-days as a landscape column table with time ranges, titles, places and no hour grid', async () => {
    useUi.setState({ view: 'week', date: new Date(2026, 11, 30) });
    putObjects([
      rawEvent('work', 'w1', { title: 'Annual review', location: 'Room 4', start: new Date(2026, 11, 30, 10, 0), end: new Date(2026, 11, 30, 11, 30) }),
      rawEvent('home', 'w2', { title: 'Hidden note', location: 'Private room', hidden: true, start: new Date(2026, 11, 30, 14, 0), end: new Date(2026, 11, 30, 15, 0) }),
    ]);

    await mountHost();
    let printRoot = triggerBeforePrint();
    expect(printRoot.querySelector('style[data-print-page]')!.textContent).toContain('size: landscape');
    expect(printRoot.querySelectorAll('thead th')).toHaveLength(7);
    const wedCell = printRoot.querySelector('[data-day="2026-12-30"]')!;
    expect(wedCell.textContent).toContain('10:00');
    expect(wedCell.textContent).toContain('11:30');
    expect(wedCell.textContent).toContain('Annual review');
    expect(wedCell.textContent).toContain('Room 4');
    expect(wedCell.textContent).toContain('Hidden event');
    expect(wedCell.textContent).not.toContain('Hidden note');
    expect(wedCell.textContent).not.toContain('Private room');
    expect(printRoot.querySelector('.time-grid-bg')).toBeNull();
    triggerAfterPrint();

    // 4 days view has 4 columns.
    useUi.setState({ view: 'days', date: new Date(2026, 11, 30) });
    printRoot = triggerBeforePrint();
    expect(printRoot.querySelector('style[data-print-page]')!.textContent).toContain('size: landscape');
    expect(printRoot.querySelectorAll('thead th')).toHaveLength(4);
  });

  it('renders Day in portrait with notes and Agenda in portrait without notes', async () => {
    useUi.setState({ view: 'day', date: new Date(2026, 11, 15) });
    putObjects([
      rawEvent('work', 'd1', { title: 'Dentist', location: 'Main street 5', description: 'Bring card\nArrive early', start: new Date(2026, 11, 15, 9, 0), end: new Date(2026, 11, 15, 9, 45) }),
      rawEvent('work', 'd2', { title: 'Surprise visit', location: 'Secret place', description: 'Do not show', hidden: true, start: new Date(2026, 11, 15, 13, 0), end: new Date(2026, 11, 15, 14, 0) }),
    ]);

    await mountHost();
    let printRoot = triggerBeforePrint();
    expect(printRoot.querySelector('style[data-print-page]')!.textContent).toContain('size: portrait');
    // The one day is the title, said once.
    expect(printRoot.querySelector('h1')!.textContent).toBe('Tuesday, December 15, 2026');
    expect(printRoot.querySelector('h2')).toBeNull();
    expect(printRoot.textContent).toContain('Dentist');
    expect(printRoot.textContent).toContain('Main street 5');
    expect(printRoot.querySelector('.print-notes')!.textContent).toContain('Bring card');
    // Hidden event leaks neither title, location nor notes.
    expect(printRoot.textContent).toContain('Hidden event');
    expect(printRoot.textContent).not.toContain('Surprise visit');
    expect(printRoot.textContent).not.toContain('Secret place');
    expect(printRoot.textContent).not.toContain('Do not show');
    triggerAfterPrint();

    // Agenda omits notes.
    useUi.setState({ view: 'agenda', date: new Date(2026, 11, 15) });
    printRoot = triggerBeforePrint();
    expect(printRoot.querySelector('style[data-print-page]')!.textContent).toContain('size: portrait');
    expect(printRoot.textContent).toContain('Dentist');
    expect(printRoot.textContent).toContain('Main street 5');
    expect(printRoot.querySelector('h2.print-day-heading')!.textContent).toContain('December 15, 2026');
    expect(printRoot.querySelector('.print-notes')).toBeNull();
    expect(printRoot.textContent).not.toContain('Bring card');
    triggerAfterPrint();

    // A week has its first and last day in the title.
    useUi.setState({ view: 'week', date: new Date(2026, 11, 30) });
    expect(triggerBeforePrint().querySelector('h1')!.textContent).toMatch(/^Dec 2\d, 2026 – Jan \d, 2027$/);
  });

  it('renders Year in landscape with 12 months and bold days that have events', async () => {
    useUi.setState({ view: 'year', date: new Date(2026, 5, 1) });
    putObjects([
      rawEvent('work', 'y1', { title: 'Summer trip', start: new Date(2026, 6, 14, 0, 0), end: new Date(2026, 6, 16, 0, 0), allDay: true }),
    ]);

    await mountHost();
    const printRoot = triggerBeforePrint();
    expect(printRoot.querySelector('style[data-print-page]')!.textContent).toContain('size: landscape');
    expect(printRoot.querySelector('h1')!.textContent).toBe('2026');
    expect(printRoot.querySelectorAll('.print-year-month')).toHaveLength(12);
    expect(printRoot.querySelector('[data-day="2026-07-14"] strong')!.textContent).toBe('14');
    expect(printRoot.querySelector('[data-day="2026-07-15"] strong')!.textContent).toBe('15');
    expect(printRoot.querySelector('[data-day="2026-07-16"] strong')).toBeNull();
  });

  it('omits the calendar legend when more than 8 calendars are visible and prints Nothing planned for empty ranges', async () => {
    useData.setState({
      calendars: Array.from({ length: 9 }, (_, i) => cal(`c${i}`, `Cal ${i + 1}`, '#1d6cd6')),
      objects: {},
    });
    useUi.setState({ view: 'agenda', date: new Date(2026, 11, 15) });

    await mountHost();
    let printRoot = triggerBeforePrint();
    expect(printRoot.querySelector('[data-print-legend]')).toBeNull();
    expect(printRoot.textContent).toContain('Nothing planned.');
    triggerAfterPrint();

    useUi.setState({ view: 'day', date: new Date(2026, 11, 15) });
    printRoot = triggerBeforePrint();
    expect(printRoot.textContent).toContain('Nothing planned.');
    triggerAfterPrint();

    useUi.setState({ view: 'week', date: new Date(2026, 11, 15) });
    printRoot = triggerBeforePrint();
    expect(printRoot.textContent).toContain('Nothing planned.');
  });

  it('renders cleanly under a dark theme without pulling dark theme tokens', async () => {
    applyTheme(themeById('lamplight'));
    useSettings.setState({ themeMode: 'fixed', theme: 'lamplight', textSize: 1.5, density: 'compact' });
    useUi.setState({ view: 'day', date: new Date(2026, 11, 15) });
    putObjects([rawEvent('work', 'dark1', { title: 'Evening concert', start: new Date(2026, 11, 15, 20, 0), end: new Date(2026, 11, 15, 22, 0) })]);

    await mountHost();
    const printRoot = triggerBeforePrint();
    expect(document.documentElement.dataset.theme).toBe('lamplight');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(printRoot.textContent).toContain('Evening concert');
    // Paper markup does not pull dark theme tokens.
    expect(printRoot.innerHTML).not.toContain('var(--bg)');
    expect(printRoot.innerHTML).not.toContain('var(--text)');
  });

  it('follows 12h/24h, weekStartsOn, showWeekends and task visibility settings', async () => {
    useUi.setState({ view: 'week', date: new Date(2026, 11, 30) });
    useSettings.setState({ timeFormat: '12h', weekStartsOn: 0, showWeekends: false, showTasksInCalendar: true, showCompletedTasks: false });
    putObjects([
      rawEvent('work', 'pm', { title: 'Afternoon call', start: new Date(2026, 11, 30, 14, 0), end: new Date(2026, 11, 30, 15, 0) }),
      rawTask('home', 'open', { title: 'Open errand', due: new Date(2026, 11, 30, 16, 0) }),
      rawTask('home', 'done', { title: 'Finished errand', due: new Date(2026, 11, 30, 17, 0), completed: true, status: 'COMPLETED' }),
    ]);

    await mountHost();
    let printRoot = triggerBeforePrint();
    expect(printRoot.querySelectorAll('thead th')).toHaveLength(5);
    expect(printRoot.textContent).toMatch(/2:00\s*PM/i);
    expect(printRoot.textContent).toContain('Open errand');
    expect(printRoot.textContent).not.toContain('Finished errand');
    triggerAfterPrint();

    useSettings.setState({ showTasksInCalendar: false });
    printRoot = triggerBeforePrint();
    expect(printRoot.textContent).not.toContain('Open errand');
    triggerAfterPrint();

    // Sunday first day of week in month view puts Sun in the first column.
    useUi.setState({ view: 'month', date: new Date(2026, 11, 15) });
    printRoot = triggerBeforePrint();
    expect(printRoot.querySelector('thead th')!.textContent).toMatch(/sun/i);
  });

  it('leaves Ctrl+P and Meta+P unhandled in useShortcuts so the browser print dialog opens', () => {
    function Harness() {
      useShortcuts();
      return null;
    }
    const host = document.getElementById('root')!;
    root = createRoot(host);
    flushSync(() => root!.render(h(Harness)));
    const ctrlP = new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, cancelable: true });
    const metaP = new KeyboardEvent('keydown', { key: 'p', metaKey: true, cancelable: true });
    window.dispatchEvent(ctrlP);
    window.dispatchEvent(metaP);
    expect(ctrlP.defaultPrevented).toBe(false);
    expect(metaP.defaultPrevented).toBe(false);
  });
});
