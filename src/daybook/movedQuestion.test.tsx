// @vitest-environment jsdom
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import { useData } from '@/store/data';
import { useOutbox, type OutboxEntry } from '@/store/outbox';
import { OutboxDialog } from './OutboxUi';

const ics = (title: string) =>
  createEventIcs({ uid: 'a', title, description: '', location: '', start: new Date(2026, 10, 12, 9, 0), end: new Date(2026, 10, 12, 10, 0), allDay: false, timezone: 'America/New_York', alarms: [], busy: true, attendees: [], categories: [] });

it('a moved item changed elsewhere is called moved, shown as it is in its new calendar, and not offered twice', async () => {
  const work = { id: 'a|work', accountId: 'a', remoteId: 'work', name: 'Work', color: '#336699', components: ['VEVENT'], visible: true, readOnly: false };
  const url = 'https://dav.example.org/work/a.ics';
  useData.setState({ calendars: [work] as never, objects: { [work.id]: { [url]: { url, etag: '1', calendarId: work.id, data: ics('Dentist') } } } });
  const entry: OutboxEntry = {
    id: 'e',
    accountId: 'a',
    calendarId: 'a|home',
    url: 'https://dav.example.org/home/a.ics',
    kind: 'delete',
    etag: '1',
    at: 1,
    state: 'conflict',
    server: { etag: '2', data: ics('Dentist at noon') },
    moved: { calendarId: work.id, url, data: ics('Dentist'), same: false },
  };
  useOutbox.setState({ entries: [entry], loaded: true });
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  root.render(h(OutboxDialog, { onClose: () => {} }));
  await vi.waitFor(() => expect(document.body.textContent).toContain('Dentist at noon'));
  const text = document.body.textContent!;
  expect(text).toContain('You moved this to Work while offline, but it was changed on another device.');
  expect(text).toContain('If you keep this device’s, that change is lost.');
  expect(text).not.toContain('You deleted');
  expect(text).not.toContain('Deleted');
  const buttons = [...document.querySelectorAll('li button')].map((b) => b.textContent);
  expect(buttons).toEqual(['Keep the server’s', 'Keep this device’s']);
  root.unmount();
});
