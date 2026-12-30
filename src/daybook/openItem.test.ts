// @vitest-environment jsdom
// Daybook: a tapped reminder opens its event or task (openItem.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RawObject } from '@/lib/ical/parse';
import { useData, type Account, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { handleIncoming } from './incoming';
import { itemRef, openItem } from './openItem';

const modal = vi.hoisted(() => ({ open: false }));
vi.mock('@/components/ui/Modal', async (original) => ({ ...(await original<typeof import('@/components/ui/Modal')>()), isModalOpen: () => modal.open }));
const card = vi.hoisted(() => ({ openTaskCard: vi.fn(), closeTaskCard: vi.fn() }));
vi.mock('./TaskCard', () => card);

const CAL = 'a|home';
const calendar: Calendar = { id: CAL, accountId: 'a', name: 'Home', color: '#336699', components: ['VEVENT', 'VTODO'], readOnly: false, visible: true, order: 0 };
const at = (day: number, hour = 9) => new Date(2027, 2, day, hour).getTime();
const pad = (n: number) => String(n).padStart(2, '0');
const local = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}0000`;
};
const raw = (name: string, body: string[]): RawObject => ({ calendarId: CAL, url: `/${name}.ics`, etag: '"1"', data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:t', ...body, 'END:VCALENDAR', ''].join('\r\n') });
const event = (uid: string, start: number, extra: string[] = []) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20270101T000000Z', `DTSTART:${local(start)}`, 'DURATION:PT1H', `SUMMARY:${uid}`, ...extra, 'END:VEVENT'];
const put = (...objects: RawObject[]) => useData.setState({ objects: { [CAL]: Object.fromEntries(objects.map((o) => [o.url, o])) } });

const popover = () => useUi.getState().popover?.occurrence;
const day = () => useUi.getState().date.toDateString();
const settle = () => vi.advanceTimersByTime(60);

beforeEach(() => {
  vi.useFakeTimers({ now: at(1) });
  modal.open = false;
  card.openTaskCard.mockClear();
  useSettings.setState({ ...DEFAULT_SETTINGS });
  useData.setState({ calendars: [calendar], accounts: [{ id: 'a', kind: 'local', name: 'x', useProxy: false } as Account], objects: {} });
  useUi.setState({ view: 'week', date: new Date(at(1)), popover: null, quickCreate: null, settings: null, searchOpen: false });
});
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe('a tapped reminder', () => {
  it('shows the event on its day', () => {
    put(raw('x', event('other', at(20))), raw('d', event('dentist', at(20))));
    handleIncoming({ kind: 'action', action: 'open-item', cal: CAL, uid: 'dentist', start: at(20) });
    settle();
    expect(popover()?.uid).toBe('dentist');
    expect(day()).toBe(new Date(at(20)).toDateString());
    expect(useUi.getState().view).toBe('week');
  });

  it('shows the instance of a repeating event it was for', () => {
    put(raw('s', event('standup', at(1), ['RRULE:FREQ=DAILY'])));
    openItem({ cal: CAL, uid: 'standup', start: at(23) });
    settle();
    expect(popover()?.start.getTime()).toBe(at(23));
  });

  it('shows an instance that was moved, at its new time', () => {
    put(raw('s', [...event('standup', at(1), ['RRULE:FREQ=DAILY']), ...event('standup', at(23, 15), [`RECURRENCE-ID:${local(at(23))}`])]));
    openItem({ cal: CAL, uid: 'standup', start: at(23, 15) });
    settle();
    expect(popover()?.start.getTime()).toBe(at(23, 15));
  });

  it('follows an event that was moved since, but takes no other instance for a deleted one', () => {
    put(raw('d', event('dentist', at(25))), raw('s', event('standup', at(1), ['RRULE:FREQ=DAILY', `EXDATE:${local(at(23))}`])));
    openItem({ cal: CAL, uid: 'dentist', start: at(20) });
    settle();
    expect(popover()?.start.getTime()).toBe(at(25));
    expect(day()).toBe(new Date(at(25)).toDateString());
    openItem({ cal: CAL, uid: 'standup', start: at(23) });
    settle();
    expect(popover()).toBeUndefined();
    expect(day()).toBe(new Date(at(23)).toDateString());
  });

  it("opens a task's card", () => {
    put(raw('t', ['BEGIN:VTODO', 'UID:bins', 'DTSTAMP:20270101T000000Z', `DUE:${local(at(21))}`, 'SUMMARY:Bins', 'END:VTODO']));
    openItem({ cal: CAL, uid: 'bins', start: at(21) });
    expect(card.openTaskCard).toHaveBeenCalledWith(expect.objectContaining({ uid: 'bins' }));
    expect(day()).toBe(new Date(at(21)).toDateString());
  });

  it('goes to the day a widget row was under, unless the event was moved since', () => {
    put(raw('t', ['BEGIN:VTODO', 'UID:bins', 'DTSTAMP:20270101T000000Z', `DUE:${local(at(2))}`, 'SUMMARY:Bins', 'END:VTODO']), raw('d', event('dentist', at(25))));
    // Overdue: under today in the widget.
    handleIncoming({ kind: 'action', action: 'open-item', cal: CAL, uid: 'bins', start: at(2), day: at(9) });
    expect(card.openTaskCard).toHaveBeenCalledWith(expect.objectContaining({ uid: 'bins' }));
    expect(day()).toBe(new Date(at(9)).toDateString());
    openItem({ cal: CAL, uid: 'dentist', start: at(20), day: at(20) });
    expect(day()).toBe(new Date(at(25)).toDateString());
  });

  it('leaves the views without a day grid, and Settings', () => {
    put(raw('d', event('dentist', at(20))));
    useUi.setState({ view: 'year', settings: 'general', searchOpen: true });
    openItem({ cal: CAL, uid: 'dentist', start: at(20) });
    expect(useUi.getState()).toMatchObject({ view: 'week', settings: null, searchOpen: false });
  });

  it('leaves something being written alone', () => {
    put(raw('d', event('dentist', at(20))));
    modal.open = true;
    openItem({ cal: CAL, uid: 'dentist', start: at(20) });
    modal.open = false;
    useUi.setState({ quickCreate: { id: 1, start: new Date(), end: new Date(), allDay: false, title: 'Half a na' } });
    openItem({ cal: CAL, uid: 'dentist', start: at(20) });
    settle();
    expect(popover()).toBeUndefined();
    expect(day()).toBe(new Date(at(1)).toDateString());
    expect(useUi.getState().quickCreate?.title).toBe('Half a na');
  });
});

describe('an item the app has not downloaded yet', () => {
  const ref = { cal: CAL, uid: 'dentist', start: at(20) };
  const arrive = () => (put(raw('d', event('dentist', at(20)))), settle());

  it('shows its day at once and opens when it arrives', () => {
    openItem(ref);
    expect(day()).toBe(new Date(at(20)).toDateString());
    vi.advanceTimersByTime(3000);
    arrive();
    expect(popover()?.uid).toBe('dentist');
  });

  it('does not open once the user has gone on, or much later', () => {
    openItem(ref);
    useUi.getState().goTo(new Date(at(5)));
    arrive();
    expect(popover()).toBeUndefined();
    put();
    openItem(ref);
    vi.advanceTimersByTime(20_000);
    arrive();
    expect(popover()).toBeUndefined();
  });

  it('opens only the last one tapped', () => {
    openItem(ref);
    openItem({ ...ref, uid: 'other' });
    arrive();
    expect(popover()).toBeUndefined();
  });
});

describe('itemRef', () => {
  it('takes only what names an item', () => {
    expect(itemRef({ cal: 'c', uid: 'u', start: 0 })).toEqual({ cal: 'c', uid: 'u', start: 0 });
    expect(itemRef({ cal: 'c', uid: 'u', start: 0, day: 5 })).toEqual({ cal: 'c', uid: 'u', start: 0, day: 5 });
    expect(itemRef({ cal: 'c', uid: 'u', start: 0, day: 'x' })).toEqual({ cal: 'c', uid: 'u', start: 0 });
    for (const bad of [{}, { cal: '', uid: 'u', start: 1 }, { cal: 'c', uid: 3, start: 1 }, { cal: 'c', uid: 'u' }, { cal: 'c', uid: 'u', start: NaN }, { cal: 'c', uid: 'u', start: 9e15 }, { cal: 'c', uid: 'u', start: 8.64e15 }, { cal: 'c', uid: 'u', start: -8.64e15 }]) expect(itemRef(bad)).toBeNull();
    // A day no view can show is left out: the item's own day is used.
    expect(itemRef({ cal: 'c', uid: 'u', start: 0, day: 8.64e15 })).toEqual({ cal: 'c', uid: 'u', start: 0 });
  });
});
