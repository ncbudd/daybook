// @vitest-environment jsdom
// The calendar asks its server every few minutes. An answer without news must not read and draw every event again.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import type { EventData, Occurrence } from '@/lib/ical/types';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useOccurrences } from './useCalendarData';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const range = { start: new Date(2026, 9, 1), end: new Date(2026, 9, 31) };
let root: Root | null = null;
let draws = 0;
let found: Occurrence[] = [];

function View() {
  draws++;
  found = useOccurrences(range);
  return null;
}

const patchAccount = (patch: object) => act(async () => useData.setState((s) => ({ accounts: s.accounts.map((a) => ({ ...a, ...patch })) })));

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useData.setState({ accounts: [], calendars: [], objects: {} });
  useSettings.setState({ myEmails: '' });
});

it('keeps the events as they are after a sync that brought nothing', async () => {
  const start = new Date(2026, 9, 5, 18);
  const event = { uid: 'gym', title: 'Gym', description: '', location: '', start, end: new Date(2026, 9, 5, 19), allDay: false, timezone: 'Europe/Berlin', alarms: [], busy: true, attendees: [{ email: 'sam@example.com', status: 'ACCEPTED' }], categories: [] } as unknown as EventData;
  useData.setState({
    accounts: [{ id: 'a', kind: 'caldav', name: 'Server', useProxy: false }],
    calendars: [{ id: 'c', accountId: 'a', remoteId: 'c', name: 'Home', color: '#1d6cd6', components: ['VEVENT'], readOnly: false, visible: true, order: 0 }],
    objects: { c: { u: { url: 'u', etag: '1', calendarId: 'c', data: createEventIcs(event) } } },
  } as never);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root!.render(h(View)));
  const [before, first] = [draws, found];
  expect(first.map((o) => o.title)).toEqual(['Gym']);
  await patchAccount({ lastSync: 1 });
  await patchAccount({ lastSync: 2, error: undefined });
  expect(draws).toBe(before);
  expect(found).toBe(first);
  // Who the user is matters: their own reply is read from it.
  await patchAccount({ email: 'sam@example.com' });
  expect(found[0].selfStatus).toBe('ACCEPTED');
});
