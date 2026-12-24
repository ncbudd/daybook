// @vitest-environment jsdom
// Daybook: "Add to calendar" from another app (Android's calendar INSERT,
// IncomingPlugin.java): the editor opens with a new event filled in, and
// content://com.android.calendar/time/<ms> opens that day.
import { beforeEach, describe, expect, it } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { handleIncoming } from './incoming';

const cal = (id: string): Calendar => ({ id, accountId: 'a', name: 'Home', color: '#336699', components: ['VEVENT'], readOnly: false, visible: true, order: 0 });

beforeEach(() => {
  useSettings.setState({ ...DEFAULT_SETTINGS, defaultEventDuration: 60 });
  useData.setState({ calendars: [cal('a|home')] });
  useUi.setState({ eventEditor: null, view: 'month', date: new Date(2026, 0, 1) });
});

const editor = () => useUi.getState().eventEditor;

describe('a new event from another app', () => {
  it('fills in the times, title, description and place, and saves nothing', () => {
    const begin = new Date(2026, 11, 10, 18, 30).getTime();
    const end = new Date(2026, 11, 10, 20, 0).getTime();
    handleIncoming({ kind: 'new-event', begin, end, title: '  Dinner at Sam’s ', description: 'Bring wine', location: '12 Oak St' });
    const e = editor()!;
    expect(e.mode).toBe('create');
    expect(e.calendarId).toBe('a|home');
    expect(e.data.start.getTime()).toBe(begin);
    expect(e.data.end.getTime()).toBe(end);
    expect(e.data.allDay).toBe(false);
    expect(e.data.title).toBe('Dinner at Sam’s');
    expect(e.data.description).toBe('Bring wine');
    expect(e.data.location).toBe('12 Oak St');
    expect(useData.getState().objects?.['a|home']).toBeUndefined();
  });

  it('gives a start without an end the usual length', () => {
    const begin = new Date(2026, 11, 10, 9, 0).getTime();
    handleIncoming({ kind: 'new-event', begin });
    expect(editor()!.data.end.getTime() - begin).toBe(60 * 60000);
  });

  it('ignores an end before the start', () => {
    const begin = new Date(2026, 11, 10, 9, 0).getTime();
    handleIncoming({ kind: 'new-event', begin, end: begin - 1 });
    expect(editor()!.data.end.getTime() - begin).toBe(60 * 60000);
  });

  it("reads an all-day begin at midnight UTC as that day, whatever the phone's zone", () => {
    handleIncoming({ kind: 'new-event', allDay: true, begin: Date.UTC(2026, 11, 10), end: Date.UTC(2026, 11, 12) });
    const e = editor()!;
    expect(e.data.allDay).toBe(true);
    expect(e.data.start).toEqual(new Date(2026, 11, 10));
    expect(e.data.end).toEqual(new Date(2026, 11, 12));
  });

  it('makes an all-day event without an end one day long', () => {
    handleIncoming({ kind: 'new-event', allDay: true, begin: Date.UTC(2026, 11, 10) });
    expect(editor()!.data.end).toEqual(new Date(2026, 11, 11));
  });

  it('starts at the next half hour today when no time came', () => {
    const before = Date.now();
    handleIncoming({ kind: 'new-event', title: 'Call back' });
    const e = editor()!;
    expect(e.data.title).toBe('Call back');
    expect(e.data.start.getTime()).toBeGreaterThanOrEqual(before);
    expect(e.data.start.getTime() - before).toBeLessThanOrEqual(30 * 60000);
    expect(e.data.start.getMinutes() % 30).toBe(0);
  });

  it('cuts very long text and drops what is not text', () => {
    handleIncoming({ kind: 'new-event', title: 'x'.repeat(2000), location: 42 as unknown as string });
    expect(editor()!.data.title).toHaveLength(500);
    expect(editor()!.data.location).toBe('');
  });

  it('opens nothing without a calendar to put it in', () => {
    useData.setState({ calendars: [] });
    handleIncoming({ kind: 'new-event', title: 'x' });
    expect(editor()).toBeNull();
  });
});

describe('a time in Android’s calendar', () => {
  it('opens that day in the day view', () => {
    const ms = new Date(2026, 11, 24, 15, 0).getTime();
    handleIncoming({ kind: 'action', action: 'open-day', day: ms });
    expect(useUi.getState().view).toBe('day');
    const d = useUi.getState().date;
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 11, 24]);
  });
});

describe("the launcher icon's shortcuts", () => {
  it('open today in the day view, and the tasks', () => {
    handleIncoming({ kind: 'action', action: 'open-today' });
    const { view, date } = useUi.getState();
    expect(view).toBe('day');
    expect(date.toDateString()).toBe(new Date().toDateString());

    useSettings.setState({ tasksPanelOpen: false });
    handleIncoming({ kind: 'action', action: 'open-tasks' });
    expect(useSettings.getState().tasksPanelOpen).toBe(true);
  });
});
