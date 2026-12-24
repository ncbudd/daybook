// @vitest-environment jsdom
// Signing out on this device: what the app does between the wipe and the new page.
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let reload: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // A page of its own each time: once signed out, a page keeps nothing until it is loaded again.
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 204 })),
  );
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps nothing that a sync brings after the browser was wiped', async () => {
  const { signOutHere } = await import('./DaybookSettings');
  const { useData } = await import('@/store/data');
  const { useSettings } = await import('@/store/settings');
  const { loadObjects, saveObjects } = await import('@/lib/storage');
  localStorage.setItem('daybook.session', '{}');
  await saveObjects('a|work', [{ calendarId: 'a|work', url: '/1.ics', etag: '1', data: 'SUMMARY:Dentist' }]);

  const out = signOutHere();
  await vi.waitFor(() => expect(localStorage.getItem('daybook.session')).toBeNull());
  // The answer of a sync that was on its way, before the page is loaded again.
  useData.setState({ accounts: [{ id: 'a', kind: 'caldav', name: 'sam@example.com', useProxy: true }] });
  useSettings.setState({ defaultCalendarId: 'a|work' });
  const late = saveObjects('a|work', [{ calendarId: 'a|work', url: '/1.ics', etag: '2', data: 'SUMMARY:Dentist' }]);
  await out;
  await late;
  useData.setState({ calendars: [] });

  expect(reload).toHaveBeenCalledOnce();
  expect({ ...localStorage }).toEqual({});
  expect(await loadObjects('a|work')).toEqual([]);
});

it('tells the server at the next start when it could not be reached, also when a sync ends during the wipe', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))));
  // An account was removed on this device once: its tabs watch this mark, and load again when it is another one.
  localStorage.setItem('calendar.accountGen', 'mark');
  const { signOutHere } = await import('./DaybookSettings');
  const { useData } = await import('@/store/data');
  const { registerWipeHook, signOutPending } = await import('./device');
  const pendingAtReload: boolean[] = [];
  reload.mockImplementation(() => void pendingAtReload.push(signOutPending()));
  registerWipeHook(() => {
    useData.setState({ calendars: [] });
  });

  await signOutHere();
  // Loaded again too early, the old cookie would open the calendar at the next start.
  expect(pendingAtReload).toEqual([true]);
});

it('takes down the task reminders still on screen', async () => {
  const notes = [{ close: vi.fn() }, { close: vi.fn() }];
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ getNotifications: async () => notes }) } });
  try {
    const { wipeLocalData } = await import('./device');
    await wipeLocalData();
    for (const note of notes) expect(note.close).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  }
});

it('goes on after the sign-in that follows a session ended elsewhere, without loading the page a second time', async () => {
  // An account was removed on this device once.
  localStorage.setItem('calendar.accountGen', 'mark');
  localStorage.setItem('calendar.data', '{}');
  // Gate.tsx: it looks for unsent changes, wipes, and the app then starts on the same page.
  const { loadQueue } = await import('@/lib/storage');
  const { wipeLocalData } = await import('./device');
  expect(await loadQueue()).toEqual([]);
  await wipeLocalData();
  const { useData } = await import('@/store/data');
  useData.setState({ calendars: [] });
  expect(reload).not.toHaveBeenCalled();
  expect(localStorage.getItem('calendar.data')).not.toBeNull();
});
