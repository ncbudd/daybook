// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar } from '@/store/data';
import type { Occurrence, Task } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { LONG_PRESS_MS, TimeGridView } from './TimeGridView';

const data = vi.hoisted(() => ({ occurrences: [] as Occurrence[], tasks: [] as Task[], calendars: new Map<string, Calendar>() }));
vi.mock('@/hooks/useCalendarData', () => ({
  useCalendarMap: () => data.calendars,
  useOccurrences: () => data.occurrences,
  useTasks: () => data.tasks,
}));
const actions = vi.hoisted(() => ({ moveOccurrence: vi.fn(() => Promise.resolve()), openEditTask: vi.fn(), toggleTask: vi.fn() }));
vi.mock('@/lib/actions', () => actions);

// Seven days of 100 px; the grid is 56 px an hour, so 28 px are 30 minutes.
const WIDTH = 700;
const HOUR = 56;
const days = Array.from({ length: 7 }, (_, i) => new Date(2026, 9, 12 + i));
const calendar = (id: string, readOnly = false): Calendar => ({ id, accountId: 'local', remoteId: id, name: id, color: '#0a7268', components: ['VEVENT'], readOnly, visible: true, order: 0 }) as Calendar;
const occurrence = (key: string, calendarId: string, start: Date, end: Date): Occurrence =>
  ({ key, objectUrl: key, calendarId, uid: key, title: key, location: '', description: '', start, end, allDay: false, busy: true, isRecurring: false, isException: false, alarms: [], floating: false }) as Occurrence;

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom lays nothing out: every element is the grid's size.
  HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, width: WIDTH, height: 24 * HOUR, right: WIDTH, bottom: 24 * HOUR, toJSON: () => ({}) });
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} }),
  });
  useSettings.setState({ density: 'comfortable', defaultEventDuration: 30, showTasksInCalendar: false, dimPastEvents: false });
  useUi.setState({ popover: null, quickCreate: null });
  data.calendars = new Map([
    ['work', calendar('work')],
    ['feed', calendar('feed', true)],
  ]);
  data.occurrences = [
    occurrence('standup', 'work', new Date(2026, 9, 14, 9), new Date(2026, 9, 14, 10)),
    occurrence('holiday', 'feed', new Date(2026, 9, 15, 9), new Date(2026, 9, 15, 10)),
  ];
  data.tasks = [];
  actions.moveOccurrence.mockClear();
});

afterEach(() => {
  root?.unmount();
  root = null;
  vi.useRealTimers();
});

function grid() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  flushSync(() => root!.render(h(TimeGridView, { days })));
  return host;
}

let ids = 1;
/** Dispatches a pointer event and lets React draw what it changed (moves are drawn later than presses otherwise). */
function pointer(type: string, target: Element, x: number, y: number, pointerType: 'touch' | 'mouse', pointerId: number) {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerType, pointerId, isPrimary: true, button: 0 });
  act(() => void target.dispatchEvent(event));
  return event;
}
function click(target: Element, x: number, y: number) {
  flushSync(() => target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 })));
}

const chip = (host: HTMLElement, key: string) => host.querySelector(`[data-occ="${key}"]`)!;
// Wednesday 14 Oct, 9:15: on the stand-up.
const ON_STANDUP = { x: 250, y: 9.25 * HOUR };

describe('a hidden event in the time grid', () => {
  it('shows "Hidden event" and neither its title nor its place, also to a screen reader', () => {
    data.occurrences = [{ ...occurrence('party', 'work', new Date(2026, 9, 14, 9), new Date(2026, 9, 14, 11)), title: 'Surprise party for Ola', location: 'Ola flat', hidden: true }];
    const host = grid();
    expect(host.textContent).toContain('Hidden event');
    expect(host.innerHTML).not.toContain('Surprise');
    expect(host.innerHTML).not.toContain('Ola');
  });
});

describe('a tap in the time grid', () => {
  it('opens the event only with the click that follows it, so the sheet is not closed by that click', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
    expect(useUi.getState().popover).toBeNull();
    click(chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y);
    expect(useUi.getState().popover?.occurrence.key).toBe('standup');
  });

  it('opens the event for a screen reader, whose click comes with no press before it', () => {
    const host = grid();
    act(() => (chip(host, 'standup') as HTMLElement).click());
    expect(useUi.getState().popover?.occurrence.key).toBe('standup');
    expect(useUi.getState().quickCreate).toBeNull();
  });

  it('on an empty slot starts a new event there, at the half hour', () => {
    const host = grid();
    const columns = host.querySelector('.time-grid-bg')!;
    const id = ids++;
    pointer('pointerdown', columns, 450, 14.6 * HOUR, 'touch', id);
    pointer('pointerup', columns, 451, 14.6 * HOUR, 'touch', id);
    expect(useUi.getState().quickCreate).toBeNull();
    click(columns, 451, 14.6 * HOUR);
    const qc = useUi.getState().quickCreate!;
    expect([qc.start, qc.end, qc.allDay]).toEqual([new Date(2026, 9, 16, 14, 30), new Date(2026, 9, 16, 15), false]);
  });

  it('opens nothing after a mouse moved the event', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'mouse', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 10, 'mouse', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + HOUR, 'mouse', id);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + HOUR, 'mouse', id);
    click(chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + HOUR);
    expect(useUi.getState().popover).toBeNull();
    expect(actions.moveOccurrence).toHaveBeenCalledWith(data.occurrences[0], new Date(2026, 9, 14, 10), new Date(2026, 9, 14, 11), false);
  });
});

describe('dragging an event to the edge of its day', () => {
  it('up to the top lands on 00:00 of the same day, not on 23:45 of the day before', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'mouse', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y - 10, 'mouse', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, 0, 'mouse', id);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, 0, 'mouse', id);
    expect(actions.moveOccurrence).toHaveBeenCalledWith(data.occurrences[0], new Date(2026, 9, 14, 0), new Date(2026, 9, 14, 1), false);
  });

  it('down to the bottom keeps the start inside the day', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'mouse', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 10, 'mouse', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, 24 * HOUR, 'mouse', id);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, 24 * HOUR, 'mouse', id);
    const [, start] = actions.moveOccurrence.mock.calls[0] as unknown as [unknown, Date];
    expect([start.getDate(), start.getHours()]).toEqual([14, 23]);
  });

  it('dragging the second-day segment of an overnight event moves it relative to its real start', () => {
    // Monday Oct 12 22:00 – Tuesday Oct 13 02:00 (days[0] = Mon Oct 12, days[1] = Tue Oct 13)
    const overnight = occurrence('night', 'work', new Date(2026, 9, 12, 22, 0), new Date(2026, 9, 13, 2, 0));
    data.occurrences = [overnight];
    const host = grid();
    // Both Mon and Tue render a chip for 'night'; pick the Tuesday segment (index 1).
    const chips = host.querySelectorAll('[data-occ="night"]');
    expect(chips).toHaveLength(2);
    const tueChip = chips[1];
    const id = ids++;
    // Grab Tuesday (x = 150) at 01:00 (y = 1 * HOUR) and drag down 1 hour to 02:00 (y = 2 * HOUR).
    pointer('pointerdown', tueChip, 150, 1 * HOUR, 'mouse', id);
    pointer('pointermove', tueChip, 150, 1 * HOUR + 10, 'mouse', id);
    pointer('pointermove', tueChip, 150, 2 * HOUR, 'mouse', id);
    pointer('pointerup', tueChip, 150, 2 * HOUR, 'mouse', id);
    expect(actions.moveOccurrence).toHaveBeenCalledWith(overnight, new Date(2026, 9, 12, 23, 0), new Date(2026, 9, 13, 3, 0), false);
  });

  it('cancels an active drag on Escape with preventDefault, and ignores already-prevented Escape', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'mouse', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 10, 'mouse', id);
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    prevented.preventDefault();
    act(() => void window.dispatchEvent(prevented));
    // Drag is still active; an unprevented Escape cancels it and prevents default.
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(esc));
    expect(esc.defaultPrevented).toBe(true);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + HOUR, 'mouse', id);
    expect(actions.moveOccurrence).not.toHaveBeenCalled();
  });
});

describe('more items at once than fit side by side', () => {
  // jsdom has no widths of its own; the columns share this one.
  beforeEach(() => void vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH));
  afterEach(() => void vi.restoreAllMocks());
  const crowd = () => (data.occurrences = Array.from({ length: 20 }, (_, i) => occurrence(`e${i}`, 'work', new Date(2026, 9, 14, 9), new Date(2026, 9, 14, 10))));
  const tapOn = (host: HTMLElement, key: string) => {
    const id = ids++;
    pointer('pointerdown', chip(host, key), 50, ON_STANDUP.y, 'touch', id);
    pointer('pointerup', chip(host, key), 50, ON_STANDUP.y, 'touch', id);
    click(chip(host, key), 50, ON_STANDUP.y);
  };

  it('open their day from the week', () => {
    crowd();
    const host = grid();
    expect(chip(host, 'e3').hasAttribute('data-stacked')).toBe(true);
    tapOn(host, 'e3');
    expect(useUi.getState()).toMatchObject({ view: 'day', popover: null });
  });

  it('open their own details in the day itself, which has no further day to go to', () => {
    crowd();
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    flushSync(() => root!.render(h(TimeGridView, { days: [days[2]] })));
    expect(chip(host, 'e3').hasAttribute('data-stacked')).toBe(true);
    tapOn(host, 'e3');
    expect(useUi.getState().popover?.occurrence.key).toBe('e3');
  });
});

describe('an all-day event', () => {
  it('says its days, its state and its place to a screen reader', () => {
    data.occurrences = [{ ...occurrence('trip', 'work', new Date(2026, 9, 13), new Date(2026, 9, 16)), allDay: true, location: 'Lisbon', status: 'TENTATIVE' } as Occurrence];
    const label = chip(grid(), 'trip').getAttribute('aria-label');
    expect(label).toMatch(/^trip, Tuesday, October 13 – Thursday, October 15, All day, .*Lisbon$/);
  });

  it('of one day says that day once', () => {
    data.occurrences = [{ ...occurrence('off', 'work', new Date(2026, 9, 13), new Date(2026, 9, 14)), allDay: true }];
    expect(chip(grid(), 'off').getAttribute('aria-label')).toBe('off, Tuesday, October 13, All day');
  });
});

describe('the strip of all-day events, opened up', () => {
  it('scrolls instead of taking the room of the hours', () => {
    data.occurrences = Array.from({ length: 30 }, (_, i) => ({ ...occurrence(`a${i}`, 'work', new Date(2026, 9, 13), new Date(2026, 9, 14)), allDay: true }));
    const host = grid();
    const strip = host.querySelector<HTMLElement>('[data-all-day-strip]')!;
    expect(strip.style.maxHeight).toBe('');
    act(() => host.querySelector<HTMLElement>('[data-more]')!.click());
    expect([strip.style.maxHeight, strip.style.overflowY]).toEqual(['45%', 'auto']);
    expect(host.querySelectorAll('[data-all-day] [data-occ]')).toHaveLength(30);
  });
});

describe('the handle that resizes an event', () => {
  it('is not there for a finger on a short event, which it would half cover', () => {
    data.occurrences = [occurrence('short', 'work', new Date(2026, 9, 14, 9), new Date(2026, 9, 14, 9, 30)), occurrence('long', 'work', new Date(2026, 9, 15, 9), new Date(2026, 9, 15, 10))];
    const host = grid();
    expect(chip(host, 'short').querySelector('[data-resize]')!.className).toContain('pointer-coarse:hidden');
    expect(chip(host, 'long').querySelector('[data-resize]')!.className).not.toContain('pointer-coarse:hidden');
  });
});

describe('a drag in the time grid', () => {
  it('is drawn again only when it reaches another place', () => {
    const host = grid();
    const id = ids++;
    const el = chip(host, 'standup');
    pointer('pointerdown', el, ON_STANDUP.x, ON_STANDUP.y, 'mouse', id);
    pointer('pointermove', el, ON_STANDUP.x, ON_STANDUP.y + 28, 'mouse', id);
    pointer('pointermove', el, ON_STANDUP.x, ON_STANDUP.y + 28, 'mouse', id);
    let changes = 0;
    const watch = new MutationObserver((list) => (changes += list.length));
    watch.observe(host, { childList: true, subtree: true, attributes: true, characterData: true });
    for (let i = 1; i <= 4; i++) pointer('pointermove', el, ON_STANDUP.x + i, ON_STANDUP.y + 28 + i, 'mouse', id);
    changes += watch.takeRecords().length;
    expect(changes).toBe(0);
    pointer('pointermove', el, ON_STANDUP.x, ON_STANDUP.y + 56, 'mouse', id);
    changes += watch.takeRecords().length;
    expect(changes).toBeGreaterThan(0);
    watch.disconnect();
    pointer('pointerup', el, ON_STANDUP.x, ON_STANDUP.y + 56, 'mouse', id);
    expect(actions.moveOccurrence).toHaveBeenCalledWith(data.occurrences[0], new Date(2026, 9, 14, 10), new Date(2026, 9, 14, 11), false);
  });
});

describe('a long press in the time grid', () => {
  it('keeps the very first move from scrolling or refreshing the page, before anything was drawn', () => {
    vi.useFakeTimers();
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
    const first = new Event('touchmove', { bubbles: true, cancelable: true });
    act(() => {
      vi.advanceTimersByTime(LONG_PRESS_MS);
      // Within the same act nothing has been rendered yet.
      chip(host, 'standup').dispatchEvent(first);
    });
    expect(first.defaultPrevented).toBe(true);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
  });

  it('picks the event up, and the finger moves it in steps of 15 minutes', () => {
    vi.useFakeTimers();
    const host = grid();
    const id = ids++;
    const down = pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
    expect(down.defaultPrevented).toBe(false);
    // Held: no menu of the system's.
    vi.advanceTimersByTime(LONG_PRESS_MS - 50);
    const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    chip(host, 'standup').dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
    act(() => void vi.advanceTimersByTime(50));
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 28, 'touch', id);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 28, 'touch', id);
    expect(actions.moveOccurrence).toHaveBeenCalledWith(data.occurrences[0], new Date(2026, 9, 14, 9, 30), new Date(2026, 9, 14, 10, 30), false);
    // A long press opens nothing.
    expect(useUi.getState().popover).toBeNull();
  });

  it('stops the grid scrolling while the event is held', () => {
    vi.useFakeTimers();
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
    const before = new Event('touchmove', { bubbles: true, cancelable: true });
    chip(host, 'standup').dispatchEvent(before);
    expect(before.defaultPrevented).toBe(false);
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS));
    const during = new Event('touchmove', { bubbles: true, cancelable: true });
    chip(host, 'standup').dispatchEvent(during);
    expect(during.defaultPrevented).toBe(true);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
  });

  it('is no long press when the finger moved first: that is a scroll or a swipe', () => {
    vi.useFakeTimers();
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y, 'touch', id);
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 12, 'touch', id);
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS * 2));
    pointer('pointermove', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 56, 'touch', id);
    pointer('pointerup', chip(host, 'standup'), ON_STANDUP.x, ON_STANDUP.y + 56, 'touch', id);
    expect(actions.moveOccurrence).not.toHaveBeenCalled();
  });

  it('cannot move an event of a calendar that is read-only', () => {
    vi.useFakeTimers();
    const host = grid();
    const id = ids++;
    pointer('pointerdown', chip(host, 'holiday'), 350, 9.25 * HOUR, 'touch', id);
    act(() => void vi.advanceTimersByTime(LONG_PRESS_MS));
    pointer('pointermove', chip(host, 'holiday'), 350, 10.25 * HOUR, 'touch', id);
    pointer('pointerup', chip(host, 'holiday'), 350, 10.25 * HOUR, 'touch', id);
    expect(actions.moveOccurrence).not.toHaveBeenCalled();
  });
});

describe('the all-day strip', () => {
  const strip = (host: HTMLElement) => host.querySelector('[data-all-day]')!;

  it('takes a finger swiping across the days as no new event', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', strip(host), 650, 10, 'touch', id);
    pointer('pointermove', strip(host), 400, 12, 'touch', id);
    pointer('pointermove', strip(host), 80, 12, 'touch', id);
    pointer('pointerup', strip(host), 80, 12, 'touch', id);
    // Were a click to come after all, it is far from where the finger came down.
    click(strip(host), 80, 12);
    expect(useUi.getState().quickCreate).toBeNull();
  });

  it('starts a one-day all-day event on a tap', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', strip(host), 250, 10, 'touch', id);
    pointer('pointerup', strip(host), 251, 10, 'touch', id);
    click(strip(host), 251, 10);
    const qc = useUi.getState().quickCreate!;
    expect([qc.start, qc.end, qc.allDay]).toEqual([new Date(2026, 9, 14), new Date(2026, 9, 15), true]);
  });

  it('lets a mouse drag across three days for a three-day event', () => {
    const host = grid();
    const id = ids++;
    pointer('pointerdown', strip(host), 150, 10, 'mouse', id);
    pointer('pointermove', strip(host), 250, 10, 'mouse', id);
    pointer('pointermove', strip(host), 350, 10, 'mouse', id);
    pointer('pointerup', strip(host), 350, 10, 'mouse', id);
    const qc = useUi.getState().quickCreate!;
    expect([qc.start, qc.end, qc.allDay]).toEqual([new Date(2026, 9, 13), new Date(2026, 9, 16), true]);
  });

  it('dismisses an open popover instead of starting an all-day selection', () => {
    const host = grid();
    useUi.setState({ popover: { occurrence: data.occurrences[0], anchor: { x: 0, y: 0, width: 10, height: 10 } } });
    const id = ids++;
    pointer('pointerdown', strip(host), 150, 10, 'mouse', id);
    pointer('pointerup', strip(host), 150, 10, 'mouse', id);
    expect(useUi.getState().popover).toBeNull();
    expect(useUi.getState().quickCreate).toBeNull();
  });
});

describe('completed tasks in the time grid', () => {
  it('follows settings.showCompletedTasks', () => {
    data.tasks = [{ title: 'File taxes', calendarId: 'work', objectUrl: 't1', uid: 't1', completed: true, due: new Date(2026, 9, 14, 11), dueAllDay: false } as Task];
    useSettings.setState({ showTasksInCalendar: true, showCompletedTasks: false });
    const host = grid();
    expect(host.textContent).not.toContain('File taxes');
    act(() => useSettings.setState({ showCompletedTasks: true }));
    expect(host.textContent).toContain('File taxes');
  });
});

describe('the days beside these during a swipe', () => {
  const shifted = (n: number) => days.map((d) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));

  it('are drawn in the headers, the all-day strip and the hours, only while a finger swipes', () => {
    expect(grid().querySelector('[data-pager-peer]')).toBeNull();
    root!.unmount();
    data.occurrences.push(occurrence('review', 'work', new Date(2026, 9, 21, 11), new Date(2026, 9, 21, 12)));
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    act(() => root!.render(h(TimeGridView, { days, peers: { before: shifted(-7), after: shifted(7) } })));
    const after = host.querySelectorAll<HTMLElement>('[data-pager-peer="1"]');
    expect(after).toHaveLength(3);
    expect(host.querySelectorAll('[data-pager-peer="-1"]')).toHaveLength(3);
    for (const peer of after) {
      expect(peer.parentElement!.hasAttribute('data-pager')).toBe(true);
      expect(peer.hasAttribute('inert')).toBe(true);
      expect(peer.className).toContain('left-full');
    }
    const [heads, , hours] = after;
    expect([...heads.children].map((d) => d.lastElementChild!.textContent)).toEqual(['19', '20', '21', '22', '23', '24', '25']);
    expect(hours.textContent).toContain('review');
    // Nothing in them is an event to touch.
    expect(hours.querySelector('[data-occ]')).toBeNull();
  });
});

describe('an event of no length', () => {
  it('at midnight is drawn at the top of its day', () => {
    data.occurrences = [occurrence('launch', 'work', new Date(2026, 9, 14), new Date(2026, 9, 14))];
    const host = grid();
    expect(host.querySelectorAll('[data-occ="launch"]')).toHaveLength(1);
    const column = chip(host, 'launch').parentElement!;
    expect([...column.parentElement!.children].indexOf(column)).toBe(2);
  });
});
