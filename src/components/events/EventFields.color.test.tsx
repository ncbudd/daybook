// @vitest-environment jsdom
// The event form's colour popover: a swatch closes it, a colour of one's own keeps it open while it is being chosen.
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EventData } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { CalendarRow } from './EventFields';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
});

beforeEach(() => {
  useSettings.setState({});
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

const event: EventData = {
  uid: 'u1',
  title: 'Sync',
  start: new Date(2026, 9, 14, 9),
  end: new Date(2026, 9, 14, 10),
  allDay: false,
  timezone: 'floating',
  location: '',
  description: '',
  busy: true,
  alarms: [],
  attendees: [],
  categories: [],
};

let color: string | undefined;

function Form() {
  const [data, setData] = useState<EventData>(event);
  color = data.color;
  return h(CalendarRow, { data, set: (p: Partial<EventData>) => setData((d) => ({ ...d, ...p })), calendars: [], calendarId: 'c1', onCalendar: () => {} });
}

const field = () => document.querySelector<HTMLInputElement>('input[type="color"]');
const pick = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field()!, value);
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });

async function open() {
  await act(async () => root!.render(h(Form)));
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Event color"]')!.click());
  expect(field()).not.toBeNull();
}

describe('the colour of an event', () => {
  it('can be moved about in the custom field, which reports every step', async () => {
    await open();
    await pick('#123456');
    expect(field()).not.toBeNull();
    await pick('#234567');
    expect(color).toBe('#234567');
  });

  it('is done with one press on a swatch', async () => {
    await open();
    await act(async () => document.querySelector<HTMLButtonElement>('button[title="Gold"]')!.click());
    expect(color).toBe('#af8700');
    expect(field()).toBeNull();
  });
});
