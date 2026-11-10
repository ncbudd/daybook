// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Occurrence } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';

const actions = vi.hoisted(() => ({ moveOccurrence: vi.fn((..._args: unknown[]) => Promise.resolve()) }));
vi.mock('@/lib/actions', () => actions);

import { cancelKeyMove, describeMove, flushKeyMove, handleKeyMove, KEY_MOVE_SETTLE_MS, keyMove, keyStepOf, movedTimes, NO_STEPS, useKeyMovePreview } from './keyMove';

const cal = (id: string, readOnly = false): Calendar => ({ id, accountId: 'local', name: id, color: '#3366cc', components: ['VEVENT'], readOnly, visible: true, order: 0 });

const occ = (over: Partial<Occurrence> = {}): Occurrence => ({
  key: 'local://home/a.ics',
  objectUrl: 'local://home/a.ics',
  calendarId: 'home',
  uid: 'a',
  title: 'Standup',
  location: '',
  description: '',
  start: new Date(2026, 10, 12, 9),
  end: new Date(2026, 10, 12, 9, 30),
  allDay: false,
  busy: true,
  isRecurring: false,
  isException: false,
  alarms: [],
  floating: false,
  ...over,
});

const key = (k: string, mods: { alt?: boolean; shift?: boolean; ctrl?: boolean; meta?: boolean } = {}) => ({ key: k, altKey: !!mods.alt, shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta });

beforeEach(() => {
  vi.useFakeTimers();
  useSettings.setState({ language: 'en', timeFormat: '12h' });
  useData.setState({ calendars: [cal('home'), cal('feed', true)] });
  useUi.setState({ toasts: [] });
  actions.moveOccurrence.mockClear();
});

afterEach(() => {
  cancelKeyMove();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('which keys move an event', () => {
  it('reads Alt+arrows, Shift+Alt+up/down, and nothing with Ctrl, Meta or without Alt', () => {
    expect(keyStepOf(key('ArrowDown', { alt: true }))).toEqual({ ...NO_STEPS, minutes: 1 });
    expect(keyStepOf(key('ArrowUp', { alt: true }))).toEqual({ ...NO_STEPS, minutes: -1 });
    expect(keyStepOf(key('ArrowRight', { alt: true }))).toEqual({ ...NO_STEPS, days: 1 });
    expect(keyStepOf(key('ArrowLeft', { alt: true }))).toEqual({ ...NO_STEPS, days: -1 });
    expect(keyStepOf(key('ArrowDown', { alt: true, shift: true }))).toEqual({ ...NO_STEPS, resize: 1 });
    expect(keyStepOf(key('ArrowLeft', { alt: true, shift: true }))).toBeNull();
    expect(keyStepOf(key('ArrowDown'))).toBeNull();
    expect(keyStepOf(key('ArrowDown', { alt: true, ctrl: true }))).toBeNull();
    expect(keyStepOf(key('ArrowDown', { alt: true, meta: true }))).toBeNull();
    expect(keyStepOf(key('a', { alt: true }))).toBeNull();
    // The month view: up and down are weeks.
    expect(keyStepOf(key('ArrowUp', { alt: true }), true)).toEqual({ ...NO_STEPS, days: -7 });
  });
});

describe('where it goes', () => {
  const start = new Date(2026, 10, 12, 9);
  const end = new Date(2026, 10, 12, 10);

  it('moves by 15 minutes, by days, and resizes no shorter than a step', () => {
    expect(movedTimes(start, end, false, { ...NO_STEPS, minutes: 3 })).toEqual({ start: new Date(2026, 10, 12, 9, 45), end: new Date(2026, 10, 12, 10, 45) });
    expect(movedTimes(start, end, false, { ...NO_STEPS, days: -2 })).toEqual({ start: new Date(2026, 10, 10, 9), end: new Date(2026, 10, 10, 10) });
    expect(movedTimes(start, end, false, { ...NO_STEPS, resize: 2 })).toEqual({ start, end: new Date(2026, 10, 12, 10, 30) });
    expect(movedTimes(start, end, false, { ...NO_STEPS, resize: -10 })).toEqual({ start, end: new Date(2026, 10, 12, 9, 15) });
    // An all-day event moves by days only.
    const day = new Date(2026, 10, 12);
    expect(movedTimes(day, new Date(2026, 10, 13), true, { minutes: 4, days: 1, resize: 2 })).toEqual({ start: new Date(2026, 10, 13), end: new Date(2026, 10, 14) });
  });

  it('keeps the time on the clock across the night the clocks change (Europe/Warsaw, 29 March 2026)', () => {
    const before = new Date(2026, 2, 28, 9);
    const moved = movedTimes(before, new Date(2026, 2, 28, 10), false, { ...NO_STEPS, days: 1 });
    expect(moved.start.getHours()).toBe(9);
    expect(moved.end.getHours()).toBe(10);
    expect(moved.start.getDate()).toBe(29);
    // 23 hours later, as that day is.
    expect(moved.start.getTime() - before.getTime()).toBe(23 * 3600000);
    // Minutes are exact time: 01:45 + 15 min is 03:00 that night.
    const late = movedTimes(new Date(2026, 2, 29, 1, 45), new Date(2026, 2, 29, 3, 30), false, { ...NO_STEPS, minutes: 1 });
    expect(late.start.getHours()).toBe(3);
    expect(late.start.getMinutes()).toBe(0);
  });

  it('says where it goes, in the 12-hour clock', () => {
    expect(describeMove(new Date(2026, 10, 12, 9, 15), new Date(2026, 10, 12, 9, 45), false, false)).toBe('Moving to Thu, Nov 12, 9:15 AM – 9:45 AM');
    expect(describeMove(new Date(2026, 10, 12, 9), new Date(2026, 10, 12, 10, 30), false, true)).toBe('Ends at 10:30 AM');
    expect(describeMove(new Date(2026, 10, 13), new Date(2026, 10, 14), true, false)).toBe('Moving to Fri, Nov 13');
  });
});

describe('a burst of presses', () => {
  it('is one write, a moment after the last press, with a preview meanwhile', async () => {
    const o = occ();
    keyMove(o, { ...NO_STEPS, minutes: 1 });
    keyMove(o, { ...NO_STEPS, minutes: 1 });
    keyMove(o, { ...NO_STEPS, days: 1 });
    expect(useKeyMovePreview.getState().preview).toMatchObject({ key: o.key, start: new Date(2026, 10, 13, 9, 30), end: new Date(2026, 10, 13, 10) });
    vi.advanceTimersByTime(KEY_MOVE_SETTLE_MS - 10);
    expect(actions.moveOccurrence).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20);
    await vi.waitFor(() => expect(actions.moveOccurrence).toHaveBeenCalledTimes(1));
    expect(actions.moveOccurrence).toHaveBeenCalledWith(o, new Date(2026, 10, 13, 9, 30), new Date(2026, 10, 13, 10), false);
    expect(useKeyMovePreview.getState().preview).toBeNull();
  });

  it('is said to a screen reader', async () => {
    keyMove(occ(), { ...NO_STEPS, minutes: 1 });
    vi.advanceTimersByTime(100);
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Moving to Thu, Nov 12, 9:15 AM – 9:45 AM');
  });

  it('saves the first event when another one is moved, writes nothing for a move back, and drops a move on Escape', async () => {
    const a = occ();
    const b = occ({ key: 'local://home/b.ics', objectUrl: 'local://home/b.ics' });
    keyMove(a, { ...NO_STEPS, minutes: 1 });
    keyMove(b, { ...NO_STEPS, minutes: -1 });
    await vi.waitFor(() => expect(actions.moveOccurrence).toHaveBeenCalledTimes(1));
    expect(actions.moveOccurrence.mock.calls[0][0]).toBe(a);
    keyMove(b, { ...NO_STEPS, minutes: 1 });
    await flushKeyMove();
    expect(actions.moveOccurrence).toHaveBeenCalledTimes(1);
    keyMove(a, { ...NO_STEPS, days: 1 });
    const e = { key: 'Escape', altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(handleKeyMove(e as never, a)).toBe(true);
    vi.advanceTimersByTime(KEY_MOVE_SETTLE_MS * 2);
    expect(actions.moveOccurrence).toHaveBeenCalledTimes(1);
  });

  it('does not move what is read-only or cannot be resized, and takes the keys it uses', () => {
    keyMove(occ({ calendarId: 'feed' }), { ...NO_STEPS, minutes: 1 });
    expect(useUi.getState().toasts.at(-1)?.kind).toBe('error');
    expect(useKeyMovePreview.getState().preview).toBeNull();
    const press = (k: ReturnType<typeof key>) => ({ ...k, preventDefault: vi.fn(), stopPropagation: vi.fn() });
    const resize = press(key('ArrowDown', { alt: true, shift: true }));
    expect(handleKeyMove(resize as never, occ(), { resizable: false })).toBe(true);
    expect(resize.preventDefault).toHaveBeenCalled();
    expect(useKeyMovePreview.getState().preview).toBeNull();
    const allDayUp = press(key('ArrowUp', { alt: true }));
    expect(handleKeyMove(allDayUp as never, occ({ allDay: true }))).toBe(true);
    expect(useKeyMovePreview.getState().preview).toBeNull();
    const plain = press(key('ArrowDown'));
    expect(handleKeyMove(plain as never, occ())).toBe(false);
    expect(plain.preventDefault).not.toHaveBeenCalled();
  });
});
