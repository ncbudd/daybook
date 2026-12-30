import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { translate } from '@/i18n';
import { makeFormatter } from '@/hooks/useFormat';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { buildCommands, filterCommands, paletteItems, queryCommands, scoreCommand } from './commands';

vi.mock('./actions', () => ({ startNewEvent: vi.fn(), openNewTask: vi.fn() }));
vi.mock('@/daybook/QuickAddEvent', () => ({ openQuickAddEvent: vi.fn() }));

const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
const fmt = makeFormatter('en', '12h');
const NOW = new Date(2026, 10, 4, 10, 15);

const cal = (id: string, name: string, visible = true): Calendar => ({ id, accountId: 'a', name, color: '#336699', components: ['VEVENT'], readOnly: false, visible, order: 0 });

beforeEach(() => {
  useSettings.setState({ customDays: 3, tasksPanelOpen: false });
  useData.setState({ calendars: [cal('a|home', 'Home'), cal('a|work', 'Work', false)] });
  useUi.setState({ view: 'week', date: NOW, searchOpen: false, searchQuery: '' });
});
afterEach(() => vi.clearAllMocks());

describe('scoreCommand / filterCommands', () => {
  const list = [
    { id: '1', label: 'Month view', group: 'View', keywords: 'switch view' },
    { id: '2', label: 'Hide calendar: Home', group: 'Calendars', keywords: 'toggle' },
    { id: '3', label: 'Settings: Appearance', group: 'Settings', keywords: 'theme preferences' },
    { id: '4', label: 'New event', group: 'Create' },
  ];

  it('lists everything, in order, for an empty query', () => {
    expect(filterCommands(list, '').map((c) => c.id)).toEqual(['1', '2', '3', '4']);
  });

  it('finds by the start of the label or of a word in it', () => {
    expect(filterCommands(list, 'mon').map((c) => c.id)).toEqual(['1']);
    expect(filterCommands(list, 'home').map((c) => c.id)).toEqual(['2']);
    expect(filterCommands(list, 'view').map((c) => c.id)).toEqual(['1']);
  });

  it('ranks the start of the label over a word inside it', () => {
    const two = [
      { id: 'inner', label: 'Open Month', group: 'g' },
      { id: 'start', label: 'Month view', group: 'g' },
    ];
    expect(filterCommands(two, 'month').map((c) => c.id)).toEqual(['start', 'inner']);
  });

  it('needs every word, in any order, and finds keywords and headings too', () => {
    expect(filterCommands(list, 'hide home').map((c) => c.id)).toEqual(['2']);
    expect(filterCommands(list, 'home hide').map((c) => c.id)).toEqual(['2']);
    expect(filterCommands(list, 'preferences').map((c) => c.id)).toEqual(['3']);
    expect(filterCommands(list, 'create').map((c) => c.id)).toEqual(['4']);
    expect(filterCommands(list, 'hide work')).toEqual([]);
  });

  it('ignores case and accents', () => {
    expect(filterCommands([{ id: 'x', label: 'Crème brûlée', group: 'g' }], 'creme brulee')).toHaveLength(1);
    expect(scoreCommand(list[3], 'NEW')).toBeGreaterThan(0);
  });
});

describe('buildCommands', () => {
  const find = (id: string) => buildCommands(t).find((c) => c.id === id)!;

  it('offers every view, naming the N-days view by the setting', () => {
    const labels = buildCommands(t)
      .filter((c) => c.id.startsWith('view.'))
      .map((c) => c.label);
    expect(labels).toEqual(['Day view', '3 days view', 'Week view', 'Month view', 'Year view', 'Agenda view']);
    find('view.month').run();
    expect(useUi.getState().view).toBe('month');
  });

  it('shows or hides a calendar, saying which', () => {
    expect(find('calendar.a|home').label).toBe('Hide calendar: Home');
    expect(find('calendar.a|work').label).toBe('Show calendar: Work');
    find('calendar.a|work').run();
    expect(useData.getState().calendars.find((c) => c.id === 'a|work')!.visible).toBe(true);
  });

  it('opens each settings section', () => {
    const sections = buildCommands(t).filter((c) => c.id.startsWith('settings.'));
    expect(sections).toHaveLength(9);
    find('settings.appearance').run();
    expect(useUi.getState().settings).toBe('appearance');
    useUi.getState().closeSettings();
  });

  it('steps and searches', () => {
    find('go.next').run();
    expect(useUi.getState().date.getTime()).toBeGreaterThan(NOW.getTime());
    find('go.search').run();
    expect(useUi.getState().searchOpen).toBe(true);
    useUi.getState().setSearch(false);
  });

  it('toggles the tasks panel with the right words', () => {
    expect(find('go.tasks').label).toBe('Show tasks panel');
    useSettings.setState({ tasksPanelOpen: true });
    expect(find('go.tasks').label).toBe('Hide tasks panel');
  });

  it('offers Print on the web and calls window.print', () => {
    const print = vi.fn();
    const prev = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { print };
    try {
      const cmd = find('print');
      expect(cmd.label).toBe('Print');
      cmd.run();
      expect(print).toHaveBeenCalledTimes(1);
    } finally {
      if (prev === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prev;
    }
  });
});

describe('queryCommands / paletteItems', () => {
  it('offers a day to go to when the text is a date, first in the list', () => {
    const extra = queryCommands('dec 12', t, fmt, NOW);
    expect(extra[0].label).toBe('Go to Sat, Dec 12, 2026');
    const items = paletteItems(buildCommands(t), 'dec 12', t, fmt, NOW);
    expect(items[0].id).toBe('query.date');
    items[0].run();
    expect(useUi.getState().date.getDate()).toBe(12);
    expect(useUi.getState().date.getMonth()).toBe(11);
  });

  it('offers a search for anything typed, last', () => {
    const items = paletteItems(buildCommands(t), 'dentist', t, fmt, NOW);
    expect(items.map((c) => c.id)).toEqual(['query.search']);
    expect(items[0].label).toBe('Search for "dentist"');
    items[0].run();
    expect(useUi.getState().searchQuery).toBe('dentist');
    useUi.getState().setSearch(false);
  });

  it('offers nothing extra for an empty query or one letter', () => {
    expect(queryCommands('', t, fmt, NOW)).toEqual([]);
    expect(queryCommands('x', t, fmt, NOW).some((c) => c.id === 'query.search')).toBe(false);
  });
});
