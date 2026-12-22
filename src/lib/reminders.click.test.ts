// @vitest-environment jsdom
// Daybook (web): a click on a reminder's notification opens its event.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const openItem = vi.hoisted(() => vi.fn());
vi.mock('@/daybook/openItem', async (original) => ({ ...(await original<typeof import('@/daybook/openItem')>()), openItem }));

import { useData, type Account, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { startReminders } from './reminders';

class FakeNotification {
  static permission = 'granted';
  static shown: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  onclose: (() => void) | null = null;
  close = vi.fn();
  constructor(readonly title: string) {
    FakeNotification.shown.push(this);
  }
}

const calendar: Calendar = { id: 'a|home', accountId: 'a', name: 'Home', color: '#336699', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
let stop: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2027, 2, 1, 8, 40) });
  vi.stubGlobal('Notification', FakeNotification);
  FakeNotification.shown = [];
  vi.spyOn(window, 'focus').mockImplementation(() => {});
  useSettings.setState({ ...DEFAULT_SETTINGS });
});
afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  useData.setState({ calendars: [], objects: {} });
});

it('opens the event the notification is about', async () => {
  stop = startReminders();
  const data = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:t', 'BEGIN:VEVENT', 'UID:dentist', 'DTSTAMP:20270101T000000Z', 'DTSTART:20270301T090000', 'DTEND:20270301T093000', 'SUMMARY:Dentist', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:x', 'TRIGGER:-PT15M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  useData.setState((s) => ({ hydrated: true, revision: s.revision + 1, calendars: [calendar], accounts: [{ id: 'a', kind: 'local', name: 'x', useProxy: false } as Account], objects: { 'a|home': { '/d.ics': { calendarId: 'a|home', url: '/d.ics', etag: '"1"', data } } } }));
  await vi.advanceTimersByTimeAsync(10 * 60000);
  expect(FakeNotification.shown.map((n) => n.title)).toEqual(['Dentist']);
  FakeNotification.shown[0].onclick!();
  await vi.waitFor(() => expect(openItem).toHaveBeenCalledWith({ cal: 'a|home', uid: 'dentist', start: new Date(2027, 2, 1, 9).getTime() }));
  expect(window.focus).toHaveBeenCalled();
  expect(FakeNotification.shown[0].close).toHaveBeenCalled();
});
