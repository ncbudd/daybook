// @vitest-environment jsdom
// Daybook: a reminder tapped while an event is being written leaves the real editor, and its text, as they are.
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { EventEditor } from '@/components/events/EventEditor';
import { en } from '@/i18n/en';
import { LOCAL_ACCOUNT_ID, useData, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { newEventDraft } from '@/lib/actions';
import { openItem } from './openItem';

it('keeps a half-written event', () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  const home: Calendar = { id: 'local|home', accountId: LOCAL_ACCOUNT_ID, remoteId: 'home', name: 'Home', color: '#2d772a', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
  const data = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:t', 'BEGIN:VEVENT', 'UID:dentist', 'DTSTAMP:20270101T000000Z', 'DTSTART:20270301T090000', 'DTEND:20270301T093000', 'SUMMARY:Dentist', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  useSettings.setState({ ...DEFAULT_SETTINGS, defaultCalendarId: home.id });
  useData.setState({ accounts: [{ id: LOCAL_ACCOUNT_ID, kind: 'local', name: 'On this device', useProxy: false }], calendars: [home], objects: { [home.id]: { '/d.ics': { calendarId: home.id, url: '/d.ics', etag: '"1"', data } } } });
  const ref = { cal: home.id, uid: 'dentist', start: new Date(2027, 2, 1, 9).getTime() };
  const before = useUi.getState().date;

  const root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root.render(h(EventEditor)));
  const start = new Date(2027, 1, 1, 10);
  act(() => useUi.getState().openEventEditor(newEventDraft(start, new Date(2027, 1, 1, 11))));
  const title = () => document.querySelector<HTMLInputElement>(`input[placeholder="${en['editor.title']}"]`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title(), 'Half written');
    title()!.dispatchEvent(new Event('input', { bubbles: true }));
  });

  act(() => openItem(ref));
  expect(title()?.value).toBe('Half written');
  expect(useUi.getState()).toMatchObject({ popover: null, date: before });

  // With the editor closed, the same tap goes to the event's day.
  act(() => useUi.getState().openEventEditor(null));
  act(() => openItem(ref));
  expect(useUi.getState().date.toDateString()).toBe(new Date(2027, 2, 1).toDateString());
  act(() => root.unmount());
});
