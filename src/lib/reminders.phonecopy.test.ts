// @vitest-environment jsdom
// Daybook (Android): hiding or showing a calendar brings the delayed copy to the phone's calendar.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const syncNow = vi.fn(() => Promise.resolve());
vi.mock('@/lib/platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('./platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('@/daybook/phoneCalendar', () => ({ PhoneCalendar: { syncNow: () => syncNow() } }));
vi.mock('@capacitor/app', () => ({ App: { addListener: () => Promise.resolve({ remove: () => Promise.resolve() }) } }));
vi.mock('./nativeReminders', () => ({
  NativeReminders: new Proxy(
    {},
    {
      get: (_t, name) => (name === 'addListener' ? () => Promise.resolve({ remove: () => Promise.resolve() }) : () => Promise.resolve({ permission: true, standing: [] })),
    },
  ),
}));
vi.mock('./pendingDone', () => ({ takePendingDone: () => Promise.resolve() }));

import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { startReminders, visibilityKey } from './reminders';

const cal = (id: string, visible: boolean): Calendar => ({ id, accountId: 'a', remoteId: id, name: id, color: '#000', components: ['VEVENT'], readOnly: false, visible, order: 0 });

let stop: (() => void) | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  syncNow.mockClear();
  useSettings.setState({ phoneCalendar: true });
  useData.setState({ calendars: [cal('work', true), cal('home', true)], hydrated: false });
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  useSettings.setState({ phoneCalendar: false });
  useData.setState({ calendars: [] });
});

describe('visibilityKey', () => {
  it('changes with visibility and with the set of calendars only', () => {
    expect(visibilityKey([cal('a', true), cal('b', false)])).not.toBe(visibilityKey([cal('a', true), cal('b', true)]));
    expect(visibilityKey([cal('a', true)])).toBe(visibilityKey([{ ...cal('a', true), name: 'renamed' } as { id: string; visible: boolean }]));
  });
});

describe('the phone calendar copy and hidden calendars', () => {
  it('copies about five seconds after a calendar is hidden, once for several changes', () => {
    stop = startReminders();
    useData.setState({ calendars: [cal('work', false), cal('home', true)] });
    vi.advanceTimersByTime(4000);
    expect(syncNow).not.toHaveBeenCalled();
    useData.setState({ calendars: [cal('work', false), cal('home', false)] });
    vi.advanceTimersByTime(4000);
    expect(syncNow).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1500);
    expect(syncNow).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a change that is not about visibility, or with the copy off', () => {
    stop = startReminders();
    useData.setState({ calendars: [{ ...cal('work', true), name: 'Renamed' }, cal('home', true)] });
    vi.advanceTimersByTime(10000);
    expect(syncNow).not.toHaveBeenCalled();
    useSettings.setState({ phoneCalendar: false });
    useData.setState({ calendars: [cal('work', false), cal('home', true)] });
    vi.advanceTimersByTime(10000);
    expect(syncNow).not.toHaveBeenCalled();
  });
});
