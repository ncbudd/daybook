// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

const actions = vi.hoisted(() => ({ deleteOccurrence: vi.fn(() => Promise.resolve()), openEditEvent: vi.fn() }));
vi.mock('@/lib/actions', () => actions);

import type { Occurrence } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { handleEventKeys, selectEvent } from './eventKeys';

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

  it('does nothing without events', () => {
    document.body.innerHTML = '<main></main>';
    expect(selectEvent(1)).toBe(false);
  });
});
