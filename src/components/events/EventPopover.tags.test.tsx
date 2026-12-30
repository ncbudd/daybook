// @vitest-environment jsdom
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Occurrence } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { EventPopover } from './EventPopover';

const state = vi.hoisted(() => ({ categories: [] as string[] }));

vi.mock('@/hooks/useCalendarData', () => ({
  useCalendarMap: () => new Map([['work', { id: 'work', name: 'Work', color: '#0a7268', readOnly: false }]]),
  getParsedObject: () => ({}),
  currentOccurrence: () => undefined,
  selfEmailsFor: () => new Set<string>(),
}));
vi.mock('@/lib/ical/events', () => ({
  eventDataFor: () => ({
    title: 'Planning',
    location: '',
    description: '',
    url: undefined,
    attendees: [],
    organizer: undefined,
    alarms: [],
    allDay: false,
    busy: true,
    timezone: 'floating',
    rrule: undefined,
    categories: state.categories,
  }),
}));

const occurrence = {
  key: 'planning',
  objectUrl: 'planning',
  calendarId: 'work',
  title: 'Planning',
  start: new Date(2026, 9, 14, 9),
  end: new Date(2026, 9, 14, 10),
  allDay: false,
} as Occurrence;

let root: Root | null = null;

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});

beforeEach(() => {
  useSettings.setState({});
  useUi.setState({ popover: null, searchOpen: false, searchQuery: '' });
  state.categories = [];
});

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  useUi.setState({ popover: null, searchOpen: false, searchQuery: '' });
});

function open(categories: string[]) {
  root?.unmount();
  document.body.innerHTML = '';
  state.categories = categories;
  useUi.setState({ popover: { occurrence, anchor: { x: 0, y: 0, width: 10, height: 10 } }, searchOpen: false, searchQuery: '' });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(EventPopover)));
}

describe('tags on EventPopover', () => {
  it('omits the tags row when there are no tags', () => {
    open([]);
    expect(document.querySelector('[aria-label^="Search tag"]')).toBeNull();
  });

  it('shows quiet tag pills that close the popover and open search with tag: (quoted when spaced)', () => {
    open(['work', 'two words']);
    const workPill = document.querySelector<HTMLButtonElement>('button[aria-label="Search tag work"]')!;
    const spacedPill = document.querySelector<HTMLButtonElement>('button[aria-label="Search tag two words"]')!;
    expect(workPill.textContent).toBe('work');
    expect(spacedPill.textContent).toBe('two words');
    expect(workPill.className).toContain('bg-bg-weak');
    expect(workPill.className).toContain('text-text-weak');

    flushSync(() => workPill.click());
    expect(useUi.getState().popover).toBeNull();
    expect(useUi.getState().searchOpen).toBe(true);
    expect(useUi.getState().searchQuery).toBe('tag:work');

    open(['work', 'two words']);
    flushSync(() => document.querySelector<HTMLButtonElement>('button[aria-label="Search tag two words"]')!.click());
    expect(useUi.getState().popover).toBeNull();
    expect(useUi.getState().searchOpen).toBe(true);
    expect(useUi.getState().searchQuery).toBe('tag:"two words"');
  });
});
