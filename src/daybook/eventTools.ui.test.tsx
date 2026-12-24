// @vitest-environment jsdom
// The event tools on screen (ENH-4, 5, 7, 9, 13): title suggestions, the
// search's filters and marks, the travel time field and block, the keyboard
// move preview, the More menu's tools and their dialogs, the templates list.
import { act, createElement as h, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import type { EventData, Occurrence } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { t } from '@/i18n';
import { TitleRow } from '@/components/events/EventFields';
import { TravelTimeRow } from '@/components/events/TravelTimeRow';
import { eventToolItems, TravelLine } from '@/components/events/eventToolsMenu';
import { SearchOverlay } from '@/components/SearchOverlay';
import { Highlight } from '@/components/SearchFilterBar';
import { TemplatesGroup } from '@/components/settings/TemplatesGroup';
import { KeyMovePreview } from '@/components/views/KeyMovePreview';
import { TravelBlock } from '@/components/views/TravelBlock';
import { makeFormatter } from '@/hooks/useFormat';
import { EventToolDialogs } from './EventToolDialogs';
import { useEventTools } from './eventActions';
import { useKeyMovePreview } from './keyMove';
import { resetTitleIndex } from './titleIndex';
import { useTitleAutofill } from './titleSuggest';
import { currentTemplates, saveTemplates, templateFrom } from './templates';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const cal = (id: string, name: string, over: Partial<Calendar> = {}): Calendar => ({ id, accountId: 'local', name, color: '#3366cc', components: ['VEVENT'], readOnly: false, visible: true, order: 0, ...over });

const event = (over: Partial<EventData> = {}): EventData => ({
  uid: `e${Math.random()}`,
  title: 'Gym',
  description: '',
  location: 'Main St 5',
  start: new Date(2026, 9, 5, 18),
  end: new Date(2026, 9, 5, 19, 15),
  allDay: false,
  timezone: 'Europe/Berlin',
  alarms: [15],
  busy: true,
  attendees: [],
  categories: [],
  ...over,
});

function load(events: [string, EventData][], calendars = [cal('home', 'Home'), cal('work', 'Work')]) {
  const objects: Record<string, Record<string, { url: string; etag: string; calendarId: string; data: string }>> = {};
  events.forEach(([calendarId, data], i) => {
    const url = `local://${calendarId}/${i}.ics`;
    (objects[calendarId] ??= {})[url] = { url, etag: '"1"', calendarId, data: createEventIcs(data) };
  });
  act(() => useData.setState({ calendars, objects, accounts: [], revision: useData.getState().revision + 1 }));
}

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  useSettings.setState({ timeFormat: '12h', eventTemplates: undefined });
  useUi.setState({ toasts: [], eventEditor: null, searchOpen: false, searchQuery: '' });
  useEventTools.setState({ moveTarget: null, templatePicker: false });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  resetTitleIndex();
  useData.setState({ calendars: [], objects: {} });
});

function draw(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(element));
  return host;
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function choose(select: HTMLSelectElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

const byText = (root: ParentNode, selector: string, text: string) => [...root.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.includes(text));

describe('title suggestions', () => {
  /** A form like the editors': the title row with suggestions, and what was filled. */
  function Form({ onApply }: { onApply: (c: unknown) => void }) {
    const initial = event({ title: '', location: '', alarms: [10], start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 9, 30) });
    const [data, setData] = useState(initial);
    const [calendarId, setCalendarId] = useState('home');
    const suggest = useTitleAutofill({
      enabled: true,
      data,
      initial,
      calendarId,
      initialCalendarId: 'home',
      alarmsTouched: false,
      apply: (change) => {
        onApply(change);
        if (change.calendarId) setCalendarId(change.calendarId);
        setData((d) => ({ ...d, ...change.patch }));
      },
    });
    return h('form', null, h(TitleRow, { data, set: (p: Partial<EventData>) => setData((d) => ({ ...d, ...p })), suggest }), h('output', { id: 'state' }, `${data.title}|${data.location}|${calendarId}|${data.end.getHours()}:${data.end.getMinutes()}`));
  }

  it('offers past events by title and fills in the most recent one, not the date', async () => {
    load([['work', event({ travel: 20 })], ['home', event({ title: 'Dentist' })]]);
    const onApply = vi.fn();
    const host = draw(h(Form, { onApply }));
    const input = host.querySelector<HTMLInputElement>('input[name="title"]')!;
    act(() => input.focus());
    act(() => input.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    await vi.waitFor(async () => {
      type(input, 'gy');
      expect(host.querySelector('[role="option"]')).not.toBeNull();
    });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const option = host.querySelector<HTMLElement>('[role="option"]')!;
    expect(option.textContent).toContain('Gym');
    expect(option.textContent).toContain('1 h 15 min · Work · Main St 5');
    expect(host.textContent).toContain('From your past events');
    // Keyboard: down, Enter.
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(host.querySelector('#state')!.textContent).toBe('Gym|Main St 5|work|10:15');
    expect(host.querySelector('[role="option"]')).toBeNull();
  });

  it('leaves the plain field for an event being edited', () => {
    const data = event();
    const host = draw(h(TitleRow, { data, set: () => {} }));
    expect(host.querySelector('input[name="title"]')!.getAttribute('role')).toBeNull();
  });
});

describe('the search', () => {
  it('finds an event from years ago, marks the words, names its calendar and year, and filters', async () => {
    load([
      ['home', event({ title: 'Dentist Zoë', start: new Date(2019, 2, 14, 9), end: new Date(2019, 2, 14, 10) })],
      ['work', event({ title: 'Dentist follow-up', start: new Date(2031, 0, 6, 9), end: new Date(2031, 0, 6, 10) })],
    ]);
    act(() => useUi.setState({ searchOpen: true, searchQuery: '' }));
    draw(h(SearchOverlay));
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => useUi.getState().setSearch(true, 'zoe'));
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(1));
    const row = document.querySelector('[role="option"]')!;
    expect(row.querySelector('mark')!.textContent).toBe('Zoë');
    expect(row.textContent).toContain('2019');
    expect(row.textContent).toContain('Home');
    expect(document.body.textContent).toContain('Searching every year that is synced');
    expect(input).toBeTruthy();

    act(() => useUi.getState().setSearch(true, 'dentist'));
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));
    // Upcoming only.
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="When"]')!, 'upcoming');
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(1));
    expect(document.querySelector('[role="option"]')!.textContent).toContain('Work');
    // Tasks only: no events.
    act(() => byText(document, 'button[aria-pressed]', 'Tasks')!.click());
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(0));
    expect(byText(document, 'button[aria-pressed="true"]', 'Tasks')).toBeTruthy();
    // A calendar, and a stretch of time of one's own.
    act(() => byText(document, 'button[aria-pressed]', 'All')!.click());
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="Calendar"]')!, 'home');
    choose(document.querySelector<HTMLSelectElement>('select[aria-label="When"]')!, 'custom');
    expect(document.querySelector('input[type="date"]')).not.toBeNull();
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(1));
  });

  it('Enter pressed faster than the search opens what the whole text finds, not what its first letters did', async () => {
    load([
      ['home', event({ title: 'Deck', start: new Date(2031, 0, 6, 9), end: new Date(2031, 0, 6, 10) })],
      ['home', event({ title: 'Dentist', start: new Date(2031, 0, 7, 9), end: new Date(2031, 0, 7, 10) })],
    ]);
    act(() => useUi.setState({ searchOpen: true, searchQuery: '', popover: null }));
    draw(h(SearchOverlay));
    act(() => useUi.getState().setSearch(true, 'de'));
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));
    expect(document.querySelector('[role="option"]')!.textContent).toContain('Deck');
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'dentist');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => expect(useUi.getState().popover?.occurrence.title).toBe('Dentist'));
    // Its details take the focus: E and Delete are for this event, not for the one the focus was on before.
    expect(useUi.getState().popover?.viaKeyboard).toBe(true);
    act(() => useUi.setState({ popover: null, searchOpen: false }));
  });

  it('marks a match as written, whatever its accents and case', () => {
    const host = draw(h('p', null, h(Highlight, { text: 'Coffee at Café Nero', query: 'cafe' })));
    expect(host.querySelector('mark')!.textContent).toBe('Café');
    expect(host.textContent).toBe('Coffee at Café Nero');
  });
});

describe('travel time', () => {
  it('is chosen from the presets or typed, and not offered for an all-day event', () => {
    const onChange = vi.fn();
    const host = draw(h(TravelTimeRow, { value: undefined, allDay: false, onChange }));
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Travel time"]')!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['No travel time', '15 min', '30 min', '45 min', '60 min', 'Custom…']);
    choose(select, '30');
    expect(onChange).toHaveBeenLastCalledWith(30);
    choose(select, 'custom');
    const minutes = host.querySelector<HTMLInputElement>('input[aria-label="Travel time in minutes"]')!;
    type(minutes, '90');
    expect(onChange).toHaveBeenLastCalledWith(90);
    type(minutes, '');
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    act(() => root!.render(h(TravelTimeRow, { value: 25, allDay: false, onChange })));
    expect(host.textContent).toContain('A “Leave now” reminder comes this long before the start');
    act(() => root!.render(h(TravelTimeRow, { value: 25, allDay: true, onChange })));
    expect(host.querySelector('select')).toBeNull();
  });

  it('shows a custom value as custom when the editor opens', () => {
    const host = draw(h(TravelTimeRow, { value: 25, allDay: false, onChange: () => {} }));
    expect(host.querySelector<HTMLSelectElement>('select')!.value).toBe('custom');
    expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('25');
  });

  it('follows a travel time filled in by a title suggestion', () => {
    const row = (value: number | undefined) => h(TravelTimeRow, { value, allDay: false, onChange: () => {} });
    const host = draw(row(undefined));
    act(() => root!.render(row(20)));
    expect(host.querySelector<HTMLSelectElement>('select')!.value).toBe('custom');
    expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('20');
    act(() => root!.render(row(75)));
    expect(host.querySelector<HTMLInputElement>('input')!.value).toBe('75');
  });

  it('saves the longest travel time there is for a longer one typed, and shows it', () => {
    function Row() {
      const [value, setValue] = useState<number | undefined>(undefined);
      return h('div', null, h(TravelTimeRow, { value, allDay: false, onChange: setValue }), h('output', null, String(value)));
    }
    const host = draw(h(Row));
    choose(host.querySelector('select')!, 'custom');
    const minutes = host.querySelector<HTMLInputElement>('input')!;
    type(minutes, '900');
    expect(host.querySelector('output')!.textContent).toBe('720');
    act(() => minutes.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(minutes.value).toBe('720');
  });

  it('is drawn as a hatched block as tall as the trip, and said in the popover', () => {
    const host = draw(h('div', null, h(TravelBlock, { minutes: 30, pxPerMin: 1, color: '#3366cc' }), h(TravelLine, { minutes: 30, start: new Date(2026, 10, 12, 18), t, fmt: makeFormatter('en', '12h') })));
    const block = host.querySelector<HTMLElement>('[data-travel]')!;
    expect(block.getAttribute('aria-hidden')).toBe('true');
    expect(block.style.height).toBe('28px');
    expect(block.className).toContain('pointer-events-none');
    expect(host.textContent).toContain('30 min travel · leave at 5:30 PM');
  });
});

describe('the keyboard move preview', () => {
  it('shows where the event goes, in the column of its new day only', () => {
    const occ = { key: 'k', title: 'Standup' } as Occurrence;
    const day = new Date(2026, 10, 12);
    act(() => useKeyMovePreview.setState({ preview: { key: 'k', occ, start: new Date(2026, 10, 12, 9, 15), end: new Date(2026, 10, 12, 9, 45), allDay: false } }));
    const host = draw(h('div', null, h(KeyMovePreview, { day, pxPerMin: 1, children: (p: { occ: Occurrence }) => h('span', null, p.occ.title) }), h(KeyMovePreview, { day: new Date(2026, 10, 13), pxPerMin: 1, children: () => h('span', null, 'other') })));
    const preview = host.querySelector<HTMLElement>('[data-keymove-preview]')!;
    expect(preview.style.top).toBe(`${9 * 60 + 15 + 1}px`);
    expect(host.textContent).toBe('Standup');
    act(() => useKeyMovePreview.setState({ preview: null }));
    expect(host.querySelector('[data-keymove-preview]')).toBeNull();
  });
});

describe('the More menu and its dialogs', () => {
  const occ = (over: Partial<Occurrence> = {}) =>
    ({ key: 'local://home/0.ics', objectUrl: 'local://home/0.ics', calendarId: 'home', uid: 'gym', title: 'Gym', start: new Date(2026, 9, 5, 18), end: new Date(2026, 9, 5, 19, 15), isRecurring: false, ...over }) as Occurrence;

  it('offers move, duplicate to tomorrow or next week, and save as template; no move for a read-only event', () => {
    expect(eventToolItems(occ(), t, { readOnly: false }).map((i) => i.label)).toEqual(['Move to calendar…', 'Duplicate to tomorrow', 'Duplicate to next week', 'Save as template']);
    expect(eventToolItems(occ(), t, { readOnly: true }).map((i) => i.label)).toEqual(['Duplicate to tomorrow', 'Duplicate to next week', 'Save as template']);
  });

  it('moves an event to the calendar picked', async () => {
    const moveObject = vi.fn(() => Promise.resolve());
    load([['home', event({ uid: 'gym' })]], [cal('home', 'Home'), cal('work', 'Work'), cal('feed', 'Feed', { readOnly: true })]);
    act(() => useData.setState({ moveObject }));
    draw(h(EventToolDialogs));
    act(() => useEventTools.setState({ moveTarget: occ({ isRecurring: true }) }));
    expect(document.body.textContent).toContain('Every event of the series moves.');
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] li button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['Work']);
    await act(async () => buttons[0].click());
    expect(moveObject).toHaveBeenCalledWith('local://home/0.ics', 'work', expect.stringContaining('SUMMARY:Gym'), 'gym');
    await vi.waitFor(() => expect(useEventTools.getState().moveTarget).toBeNull());
  });

  it('lists the templates to start from, or says how to make one', () => {
    load([]);
    draw(h(EventToolDialogs));
    act(() => useEventTools.setState({ templatePicker: true }));
    expect(document.body.textContent).toContain('No templates yet.');
    act(() => saveTemplates([templateFrom(event({ rrule: { freq: 'WEEKLY', interval: 1, byDay: ['MO', 'WE', 'FR'] } }), 'work', [], 'a')]));
    const pick = byText(document, '[role="dialog"] li button', 'Gym')!;
    expect(pick.textContent).toContain('6:00 PM · 1 h 15 min');
    expect(pick.textContent).toContain('Main St 5');
    act(() => pick.click());
    expect(useUi.getState().eventEditor).toMatchObject({ mode: 'create', calendarId: 'work', data: { title: 'Gym', location: 'Main St 5' } });
    expect(useEventTools.getState().templatePicker).toBe(false);
  });
});

describe('new from template on a phone', () => {
  it('is in the + menu once there is a template', async () => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: /max-width/.test(query), media: query, addEventListener() {}, removeEventListener() {} }) });
    const { Fab } = await import('@/components/layout/Fab');
    const host = draw(h(Fab));
    act(() => host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click());
    expect(byText(host, '[role="menuitem"]', 'New from template')).toBeUndefined();
    act(() => saveTemplates([templateFrom(event(), 'home', [], 'a')]));
    const item = byText(host, '[role="menuitem"]', 'New from template…')!;
    act(() => item.click());
    expect(useEventTools.getState().templatePicker).toBe(true);
  });
});

describe('the templates in Settings', () => {
  it('renames in place and deletes with Undo', () => {
    saveTemplates([templateFrom(event(), 'home', [], 'a'), templateFrom(event({ title: 'Dentist' }), 'home', [], 'b')]);
    const host = draw(h(TemplatesGroup));
    expect(host.textContent).toContain('Event templates');
    const names = host.querySelectorAll<HTMLInputElement>('input[aria-label="Rename template"]');
    expect([...names].map((i) => i.value)).toEqual(['Gym', 'Dentist']);
    type(names[0], 'Morning gym');
    act(() => names[0].dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(currentTemplates().map((x) => x.name)).toEqual(['Morning gym', 'Dentist']);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete template: Dentist"]')!.click());
    expect(currentTemplates().map((x) => x.id)).toEqual(['a']);
    const toast = useUi.getState().toasts.at(-1)!;
    expect(toast.message).toBe('Template deleted');
    act(() => toast.action!.run());
    expect(currentTemplates().map((x) => x.id)).toEqual(['a', 'b']);
  });

  it('keeps a new name when Settings closes while it is typed, and one given on another device', () => {
    saveTemplates([templateFrom(event(), 'home', [], 'a')]);
    let host = draw(h(TemplatesGroup));
    const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Rename template"]')!;
    type(field(), 'Morning gym');
    act(() => root!.unmount());
    expect(currentTemplates().map((x) => x.name)).toEqual(['Morning gym']);
    host = draw(h(TemplatesGroup));
    act(() => saveTemplates(currentTemplates().map((x) => ({ ...x, name: 'Evening gym' }))));
    expect(field().value).toBe('Evening gym');
    act(() => field().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(currentTemplates().map((x) => x.name)).toEqual(['Evening gym']);
  });

  it('says how to make one when there is none', () => {
    const host = draw(h(TemplatesGroup));
    expect(host.textContent).toContain('No templates yet.');
  });
});
