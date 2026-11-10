// @vitest-environment jsdom
// Daybook: the time grid's travel blocks and keyboard moves (ENH-7, ENH-9).
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar } from '@/store/data';
import { useData } from '@/store/data';
import type { Occurrence } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { KEY_MOVE_SETTLE_MS, cancelKeyMove } from '@/daybook/keyMove';
import { TimeGridView } from './TimeGridView';

const data = vi.hoisted(() => ({ occurrences: [] as Occurrence[], calendars: new Map<string, Calendar>() }));
vi.mock('@/hooks/useCalendarData', () => ({
  useCalendarMap: () => data.calendars,
  useOccurrences: () => data.occurrences,
  useTasks: () => [],
}));
const actions = vi.hoisted(() => ({ moveOccurrence: vi.fn(() => Promise.resolve()), openEditTask: vi.fn(), toggleTask: vi.fn() }));
vi.mock('@/lib/actions', () => actions);

const days = Array.from({ length: 7 }, (_, i) => new Date(2026, 9, 12 + i));
const calendar = (id: string, readOnly = false): Calendar => ({ id, accountId: 'local', remoteId: id, name: id, color: '#0a7268', components: ['VEVENT'], readOnly, visible: true, order: 0 }) as Calendar;
const occurrence = (key: string, start: Date, end: Date, over: Partial<Occurrence> = {}): Occurrence =>
  ({ key, objectUrl: key, calendarId: 'work', uid: key, title: key, location: '', description: '', start, end, allDay: false, busy: true, isRecurring: false, isException: false, alarms: [], floating: false, ...over }) as Occurrence;

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: 700, height: 1344, right: 700, bottom: 1344, toJSON: () => ({}) });
  HTMLElement.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  useSettings.setState({ language: 'en', timeFormat: '12h', density: 'comfortable', showTasksInCalendar: false, dimPastEvents: false });
  useUi.setState({ popover: null, quickCreate: null, toasts: [] });
  data.calendars = new Map([['work', calendar('work')]]);
  useData.setState({ calendars: [calendar('work')] });
  data.occurrences = [occurrence('gym', new Date(2026, 9, 14, 18), new Date(2026, 9, 14, 19), { travel: 30 }), occurrence('standup', new Date(2026, 9, 15, 9), new Date(2026, 9, 15, 9, 30))];
  actions.moveOccurrence.mockClear();
});

afterEach(() => {
  cancelKeyMove();
  act(() => root?.unmount());
  root = null;
  vi.useRealTimers();
  document.body.innerHTML = '';
});

function grid() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(h(TimeGridView, { days })));
  return host;
}

const chip = (host: HTMLElement, key: string) => host.querySelector<HTMLElement>(`[data-occ="${key}"][role="button"]`)!;

describe('travel time in the grid', () => {
  it('is a hatched block above an event that has one, only there', () => {
    const host = grid();
    const block = chip(host, 'gym').querySelector<HTMLElement>('[data-travel]');
    expect(block).not.toBeNull();
    expect(parseFloat(block!.style.height)).toBeGreaterThan(20);
    expect(chip(host, 'standup').querySelector('[data-travel]')).toBeNull();
  });

  it('sits one level below the other events, so an event right above it covers the hatch', () => {
    const host = grid();
    expect(chip(host, 'gym').className).toContain('z-0');
    expect(chip(host, 'gym').className).not.toContain('z-[1]');
    expect(chip(host, 'standup').className).toContain('z-[1]');
  });
});

describe('moving a focused event with the keyboard', () => {
  it('previews a burst of Alt+arrows and saves it once', async () => {
    vi.useFakeTimers();
    const host = grid();
    const el = chip(host, 'standup');
    const press = (key: string, shift = false) => act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, shiftKey: shift, bubbles: true, cancelable: true })));
    press('ArrowDown');
    press('ArrowDown');
    press('ArrowRight');
    press('ArrowDown', true);
    const preview = host.querySelector<HTMLElement>('[data-keymove-preview]');
    expect(preview).not.toBeNull();
    expect(preview!.textContent).toContain('9:30 AM – 10:15 AM');
    expect(actions.moveOccurrence).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(KEY_MOVE_SETTLE_MS + 10));
    expect(actions.moveOccurrence).toHaveBeenCalledTimes(1);
    expect(actions.moveOccurrence).toHaveBeenCalledWith(data.occurrences[1], new Date(2026, 9, 16, 9, 30), new Date(2026, 9, 16, 10, 15), false);
  });

  it('leaves Enter opening the details, and the plain arrows to the page', () => {
    const host = grid();
    const el = chip(host, 'standup');
    const plain = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
    act(() => el.dispatchEvent(plain));
    expect(plain.defaultPrevented).toBe(false);
    act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(useUi.getState().popover?.occurrence.key).toBe('standup');
  });
});
