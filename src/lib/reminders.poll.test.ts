// @vitest-environment jsdom
// Daybook (Android): the poll every 30 seconds must not hand over every reminder, the agenda and the passwords again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);
const agendas = vi.hoisted(() => [] as { clock?: string }[]);
vi.mock('@/lib/platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('./platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('@capacitor/app', () => ({ App: { addListener: () => Promise.resolve({ remove: () => Promise.resolve() }) } }));
vi.mock('./nativeReminders', () => ({
  NativeReminders: new Proxy(
    {},
    {
      get: (_t, name: string) => (name === 'addListener' ? () => Promise.resolve({ remove: () => Promise.resolve() }) : (options: object) => (calls.push(name), name === 'setAgenda' && agendas.push(options), Promise.resolve({ permission: true, standing: [], snoozed: [], items: [], scheduled: 0 }))),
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
