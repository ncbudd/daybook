// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

const actions = vi.hoisted(() => ({ deleteOccurrence: vi.fn(() => Promise.resolve()), openEditEvent: vi.fn(), formOpen: vi.fn(() => false), moveOccurrence: vi.fn((..._: unknown[]) => Promise.resolve(true)) }));
vi.mock('@/lib/actions', () => actions);

import { createEventIcs } from '@/lib/ical/events';
import type { EventData, Occurrence } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { useUi } from '@/store/ui';
import { handleEventKeys, selectEvent } from './eventKeys';
import { KEY_MOVE_SETTLE_MS, keyMove, NO_STEPS } from './keyMove';

const cal = (id: string, readOnly: boolean): Calendar => ({ id, accountId: 'a', name: id, color: '#000', components: ['VEVENT'], readOnly, visible: true, order: 0 });
const occ = (calendarId: string) => ({ calendarId }) as Occurrence;
const press = (key: string, more: object = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault: vi.fn(), ...more }) as unknown as ReactKeyboardEvent;

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockClear();
  useData.setState({ calendars: [cal('mine', false), cal('shared', true)] });
});
afterEach(() => useData.setState({ calendars: [] }));

describe('the keys of the event the keyboard is on', () => {
  it('E edits it, Delete and Backspace delete it', () => {
    expect(handleEventKeys(press('e'), occ('mine'))).toBe(true);
    expect(actions.openEditEvent).toHaveBeenCalledOnce();
    expect(handleEventKeys(press('Delete'), occ('mine'))).toBe(true);
    expect(handleEventKeys(press('Backspace'), occ('mine'))).toBe(true);
    expect(actions.deleteOccurrence).toHaveBeenCalledTimes(2);
  });

  it('leave a read-only event, other keys and shortcuts alone', () => {
    expect(handleEventKeys(press('Delete'), occ('shared'))).toBe(false);
    expect(handleEventKeys(press('x'), occ('mine'))).toBe(false);
    expect(handleEventKeys(press('e', { ctrlKey: true }), occ('mine'))).toBe(false);
    expect(actions.deleteOccurrence).not.toHaveBeenCalled();
    expect(actions.openEditEvent).not.toHaveBeenCalled();
  });

  it('are for the event whose details are open, not for the one the focus stayed on', () => {
    const named = (key: string) => ({ key, calendarId: 'mine' }) as Occurrence;
    const anchor = { x: 0, y: 0, width: 0, height: 0 };
    useUi.setState({ popover: { occurrence: named('found'), anchor } });
    expect(handleEventKeys(press('e'), named('behind'))).toBe(false);
    expect(handleEventKeys(press('Delete'), named('behind'))).toBe(false);
    expect(actions.openEditEvent).not.toHaveBeenCalled();
    expect(actions.deleteOccurrence).not.toHaveBeenCalled();
    useUi.setState({ popover: { occurrence: named('behind'), anchor } });
    expect(handleEventKeys(press('e'), named('behind'))).toBe(true);
    useUi.setState({ popover: null });
  });
});

describe('the keys right after a move with the arrows, not saved yet', () => {
  const at = (hour: number): EventData => ({ uid: 'u1', title: 'Gym', description: '', location: '', start: new Date(2026, 9, 14, hour), end: new Date(2026, 9, 14, hour + 1), allDay: false, timezone: 'floating', alarms: [], busy: true, attendees: [], categories: [] });
  const store = (data: EventData) => useData.setState({ objects: { mine: { u1: { url: 'u1', etag: '1', calendarId: 'mine', data: createEventIcs(data) } } }, revision: useData.getState().revision + 1 });
  const gym = { key: 'u1', objectUrl: 'u1', calendarId: 'mine', uid: 'u1', title: 'Gym', start: at(9).start, end: at(9).end, allDay: false } as Occurrence;
  beforeEach(() => {
    vi.useFakeTimers();
    store(at(9));
    keyMove(gym, { ...NO_STEPS, minutes: 4 });
  });
  afterEach(() => {
    vi.useRealTimers();
    useData.setState({ objects: {} });
  });

  it('Delete drops the move, which would otherwise answer the question or change what is being deleted', async () => {
    handleEventKeys(press('Delete'), gym);
    await vi.advanceTimersByTimeAsync(KEY_MOVE_SETTLE_MS + 10);
    expect(actions.deleteOccurrence).toHaveBeenCalledOnce();
    expect(actions.moveOccurrence).not.toHaveBeenCalled();
  });

  it('E saves the move first and opens the event where it is then', async () => {
    actions.moveOccurrence.mockImplementationOnce(async () => (store(at(10)), true));
    handleEventKeys(press('e'), gym);
    await vi.advanceTimersByTimeAsync(KEY_MOVE_SETTLE_MS + 10);
    expect(actions.moveOccurrence).toHaveBeenCalledOnce();
    expect(actions.openEditEvent).toHaveBeenCalledOnce();
    expect(actions.openEditEvent.mock.calls[0][0].start).toEqual(at(10).start);
  });

  it('E opens nothing when the move was not saved, or over a form opened while it was', async () => {
    actions.moveOccurrence.mockResolvedValueOnce(false);
    handleEventKeys(press('e'), gym);
    await vi.advanceTimersByTimeAsync(KEY_MOVE_SETTLE_MS + 10);
    keyMove(gym, { ...NO_STEPS, minutes: 4 });
    actions.moveOccurrence.mockResolvedValueOnce(true);
    actions.formOpen.mockReturnValueOnce(true);
    handleEventKeys(press('e'), gym);
    await vi.advanceTimersByTimeAsync(KEY_MOVE_SETTLE_MS + 10);
    expect(actions.moveOccurrence).toHaveBeenCalledTimes(2);
    expect(actions.openEditEvent).not.toHaveBeenCalled();
  });
});

describe('going from event to event', () => {
  const on = () => document.activeElement?.id;
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {};
    // Everything counts as on screen, but for what says it is above it.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const top = this.tagName === 'MAIN' ? 0 : this.dataset.above ? -200 : 100;
      return { top, bottom: top + (this.tagName === 'MAIN' ? 400 : 20) } as DOMRect;
    });
    document.body.innerHTML = `<main>
      <div data-all-day><button id="trip" data-occ="t"></button></div>
      <button id="early" data-occ="e" data-above="1"></button>
      <button id="lunch" data-occ="l"></button>
      <div data-task><button role="checkbox"></button><button id="bins"></button></div>
      <div data-pager-peer="1"><button id="peer" data-occ="p"></button></div>
    </main><button id="outside" data-occ="o"></button>`;
  });
  afterEach(() => vi.restoreAllMocks());

  it('starts at the first timed one on screen, takes tasks along and stops at the ends', () => {
    expect(selectEvent(1)).toBe(true);
    expect(on()).toBe('lunch');
    selectEvent(1);
    expect(on()).toBe('bins');
    expect(selectEvent(1)).toBe(false);
    expect(on()).toBe('bins');
    for (const id of ['lunch', 'early', 'trip']) {
      selectEvent(-1);
      expect(on()).toBe(id);
    }
    expect(selectEvent(-1)).toBe(false);
  });

  it('goes to the next one when the one it was on is deleted, and to the last one left at the end', async () => {
    const remove = async (id: string) => {
      const el = document.getElementById(id)!;
      el.focus();
      actions.deleteOccurrence.mockImplementationOnce(async () => el.remove());
      handleEventKeys(press('Delete', { currentTarget: el }), { ...occ('mine'), key: el.dataset.occ! });
      await new Promise((done) => setTimeout(done, 50));
    };
    await remove('early');
    expect(on()).toBe('lunch');
    document.getElementById('bins')!.remove();
    await remove('lunch');
    expect(on()).toBe('trip');
  });

  it('leaves the keyboard where it went meanwhile', async () => {
    const early = document.getElementById('early')!;
    early.focus();
    actions.deleteOccurrence.mockImplementationOnce(async () => {
      early.remove();
      document.getElementById('outside')!.focus();
    });
    handleEventKeys(press('Delete', { currentTarget: early }), { ...occ('mine'), key: 'e' });
    await new Promise((done) => setTimeout(done, 50));
    expect(on()).toBe('outside');
  });

  it('does nothing without events', () => {
    document.body.innerHTML = '<main></main>';
    expect(selectEvent(1)).toBe(false);
  });
});
