// @vitest-environment jsdom
// Daybook (Android): the poll every 30 seconds must not hand over every reminder, the agenda and the passwords again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);
type Handed = { clock?: string; copies?: Record<string, { at: number; changed: string[] }> };
const agendas = vi.hoisted(() => [] as Handed[]);
const handed = vi.hoisted(() => [] as Handed[]);
/** What the phone answers: it kept what its background refresh read later than this page's last sync. */
const phone = vi.hoisted(() => ({ behind: false }));
/** The calendars the last sync could not get. */
const server = vi.hoisted(() => ({ stale: [] as string[] }));
vi.mock('@/store/data', async (original) => ({ ...(await original<typeof import('@/store/data')>()), staleCalendars: () => server.stale }));
vi.mock('@/lib/platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('./platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('@capacitor/app', () => ({ App: { addListener: () => Promise.resolve({ remove: () => Promise.resolve() }) } }));
vi.mock('./nativeReminders', () => ({
  NativeReminders: new Proxy(
    {},
    {
      get: (_t, name: string) => (name === 'addListener' ? () => Promise.resolve({ remove: () => Promise.resolve() }) : (options: object) => (calls.push(name), name === 'setAgenda' && agendas.push(options), name === 'setReminders' && handed.push(options), Promise.resolve({ behind: phone.behind, permission: true, standing: [], snoozed: [], items: [], scheduled: 0 }))),
    },
  ),
}));
vi.mock('./pendingDone', () => ({ takePendingDone: () => Promise.resolve() }));

import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { startReminders } from './reminders';

const cal: Calendar = { id: 'a|work', accountId: 'a', remoteId: 'work', url: 'https://dav.example.org/work/', name: 'Work', color: '#000', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
const account = { id: 'a', kind: 'caldav' as const, name: 'Server', serverUrl: 'https://dav.example.org/', username: 'me', password: 'secret', useProxy: false };
const synced = (at: number) => useData.setState((s) => ({ accounts: s.accounts.map((a) => ({ ...a, lastSync: at })) }));
const count = (name: string) => calls.filter((c) => c === name).length;
const visible = (state: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });

let stop: (() => void) | undefined;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 12, 9, 0));
  visible('visible');
  useSettings.setState({ notificationsEnabled: true });
  useData.setState({ accounts: [account], calendars: [cal], objects: { [cal.id]: {} }, hydrated: true });
  stop = startReminders();
  synced(1);
  await vi.advanceTimersByTimeAsync(5000);
  calls.length = 0;
});
afterEach(() => {
  phone.behind = false;
  server.stale = [];
  stop?.();
  vi.useRealTimers();
  visible('visible');
  useData.setState({ accounts: [], calendars: [], objects: {} });
});

describe('a poll that brought nothing', () => {
  it('looks after the notifications shown, and sends nothing else', async () => {
    for (let i = 2; i < 6; i++) {
      synced(i);
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(count('setReminders')).toBe(0);
    expect(count('setAgenda')).toBe(0);
    expect(count('setSyncConfig')).toBe(0);
    expect(count('listStanding')).toBeGreaterThan(0);
  });

  it('gives Android the 12/24-hour setting when it changes', async () => {
    useSettings.setState({ timeFormat: '24h' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(count('setAgenda')).toBe(1);
    expect(agendas.at(-1)!.clock).toBe('24h');
  });

  it('sends them when something did change', async () => {
    useData.setState((s) => ({ revision: s.revision + 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(count('setReminders')).toBe(1);
    useData.setState((s) => ({ calendars: s.calendars.map((c) => ({ ...c, visible: false })) }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(count('setSyncConfig')).toBe(1);
  });
});

describe('a page that knows less than the background refresh', () => {
  const event = (uid: string, title: string) => ({
    url: `${uid}.ics`,
    etag: title,
    calendarId: cal.id,
    data: `BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:${uid}\nDTSTART:20261014T100000Z\nSUMMARY:${title}\nEND:VEVENT\nEND:VCALENDAR`,
  });
  const objects = (...list: ReturnType<typeof event>[]) => useData.setState((s) => ({ objects: { [cal.id]: Object.fromEntries(list.map((o) => [o.url, o])) }, revision: s.revision + 1 }));

  it('says when it last synced and what was changed here since', async () => {
    objects(event('kept', 'Dentist'), event('gone', 'Vet'), event('moved', 'Call'));
    synced(1000);
    objects(event('kept', 'Dentist'), event('moved', 'Call Sam'), event('new', 'Lunch'));
    await vi.advanceTimersByTimeAsync(5000);
    const said = { at: 1000, changed: ['gone', 'moved', 'new'] };
    const sorted = (h: Handed) => ({ at: h.copies![cal.id].at, changed: [...h.copies![cal.id].changed].sort() });
    expect(sorted(handed.at(-1)!)).toEqual(said);
    expect(sorted(agendas.at(-1)!)).toEqual(said);
    // The next sync has it all.
    synced(2000);
    useData.setState((s) => ({ revision: s.revision + 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(handed.at(-1)!.copies).toEqual({ [cal.id]: { at: 2000, changed: [] } });
  });

  it('does not count a sync that could not get the calendar', async () => {
    objects(event('kept', 'Dentist'));
    synced(1000);
    server.stale = [cal.id];
    synced(2000);
    useData.setState((s) => ({ revision: s.revision + 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(handed.at(-1)!.copies).toEqual({ [cal.id]: { at: 1000, changed: [] } });
    server.stale = [];
    synced(3000);
    useData.setState((s) => ({ revision: s.revision + 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(handed.at(-1)!.copies).toEqual({ [cal.id]: { at: 3000, changed: [] } });
  });

  it('claims nothing for a calendar whose copy on this phone is missing, or may be behind, until the next sync', async () => {
    const second: Calendar = { ...cal, id: 'a|home', remoteId: 'home', name: 'Home' };
    useData.setState((s) => ({ calendars: [cal, second], revision: s.revision + 1 }));
    synced(1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(handed.at(-1)!.copies).toEqual({ [cal.id]: { at: 1000, changed: [] }, [second.id]: { at: 0, changed: [] } });
    synced(2000);
    useData.setState((s) => ({ revision: s.revision + 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(handed.at(-1)!.copies![second.id].at).toBe(2000);
  });

  it('hands everything over again after the next sync when the phone kept something newer', async () => {
    phone.behind = true;
    useData.setState((s) => ({ revision: s.revision + 1 }));
    await vi.advanceTimersByTimeAsync(5000);
    phone.behind = false;
    calls.length = 0;
    synced(50);
    await vi.advanceTimersByTimeAsync(5000);
    expect(count('setReminders')).toBe(1);
    expect(count('setAgenda')).toBe(1);
    synced(51);
    await vi.advanceTimersByTimeAsync(5000);
    expect(count('setReminders')).toBe(1);
  });
});

describe('the hourly refresh', () => {
  it('leaves what the background worker set alone while the app is off screen, and is made up for after the next sync', async () => {
    visible('hidden');
    await vi.advanceTimersByTimeAsync(3 * 3600_000);
    expect(count('setReminders')).toBe(0);
    visible('visible');
    synced(99);
    await vi.advanceTimersByTimeAsync(5000);
    expect(count('setReminders')).toBe(1);
  });

  it('goes on off screen with calendars on this phone alone, which no worker or sync looks after', async () => {
    useData.setState((s) => ({ accounts: s.accounts.map((a) => ({ ...a, lastSync: undefined })) }));
    await vi.advanceTimersByTimeAsync(5000);
    calls.length = 0;
    visible('hidden');
    await vi.advanceTimersByTimeAsync(2 * 3600_000 + 5000);
    expect(count('setReminders')).toBe(2);
  });
});
