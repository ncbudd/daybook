// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getParsedObject } from '@/hooks/useCalendarData';
import { readTask } from '@/lib/ical/tasks';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { TaskCardHost, openTaskCard } from './TaskCard';

const list: Calendar = { id: 'local|tasks', accountId: 'local', remoteId: 'tasks', name: 'Tasks', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 0 };
const NOW = new Date(2026, 10, 9, 8, 0);
const raw = {
  url: 't.ics',
  etag: '1',
  calendarId: list.id,
  data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', 'UID:u1', 'SUMMARY:Write report', 'DUE;VALUE=DATE:20261112', 'DTSTART;VALUE=DATE:20261110', 'END:VTODO', 'END:VCALENDAR', ''].join('\r\n'),
};
let root: Root | null = null;
const applyOps = vi.fn(async () => ['t.ics']);

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  applyOps.mockClear();
  useSettings.setState({ dayStartHour: 9, dayEndHour: 17, timeFormat: '12h' });
  useData.setState({ calendars: [list], objects: { [list.id]: { [raw.url]: raw } }, applyOps });
});
afterEach(() => {
  vi.useRealTimers();
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  useData.setState({ calendars: [], objects: {} });
});

describe('Schedule on the task card', () => {
  it('moves the task to the free time picked, the way a drag onto the calendar does, keeping the start before the due time', async () => {
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(TaskCardHost)));
    const task = readTask(getParsedObject(raw.url)!)!;
    flushSync(() => openTaskCard(task));
    const open = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Schedule')!;
    flushSync(() => open.click());
    const slot = [...document.querySelectorAll<HTMLButtonElement>('ul[aria-label="Free times"] button')].find((b) => b.textContent === 'Tomorrow 9:00 AM – 9:30 AM')!;
    expect(slot).toBeTruthy();
    flushSync(() => slot.click());
    await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    const [ops] = applyOps.mock.calls[0] as unknown as [{ type: string; url: string; etag: string; data: string }[]];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: 'update', url: 't.ics', etag: '1' });
    expect(ops[0].data).toMatch(/DUE[^:]*:20261110T090000/);
    // Its start date moves with it, and unknown properties stay.
    expect(ops[0].data).toMatch(/DTSTART[^:]*:20261108T090000/);
    expect(ops[0].data).toContain('SUMMARY:Write report');
  });
});

describe('the number keys on the task card', () => {
  const press = (key: string, init: KeyboardEventInit = {}) => flushSync(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })));

  it('snooze: 2 is the second choice, tomorrow', async () => {
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(TaskCardHost)));
    flushSync(() => openTaskCard(readTask(getParsedObject(raw.url)!)!));
    await new Promise((r) => setTimeout(r, 20));
    press('2', { ctrlKey: true });
    press('9');
    expect(applyOps).not.toHaveBeenCalled();
    press('2');
    await vi.waitFor(() => expect(applyOps).toHaveBeenCalledTimes(1));
    const [ops] = applyOps.mock.calls[0] as unknown as [{ data: string }[]];
    expect(ops[0].data).toMatch(/DUE[^:]*:20261110/);
  });
});
