import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
vi.mock('@capacitor/core', () => ({
  registerPlugin: () => ({
    setEnabled: ({ enabled }: { enabled: boolean }) => (calls.push(`setEnabled:${enabled}`), Promise.resolve()),
    removeAll: () => (calls.push('removeAll'), Promise.resolve()),
    requestPermission: () => Promise.resolve({ permission: true, lastRun: 0, events: 0 }),
    syncNow: () => Promise.resolve(),
  }),
  Capacitor: { isNativePlatform: () => true },
}));
vi.mock('@/lib/saveFeedback', () => ({ changeSettings: (p: { phoneCalendar: boolean }) => calls.push(`setting:${p.phoneCalendar}`) }));

import { disablePhoneCalendar, enablePhoneCalendar } from './phoneCalendar';

beforeEach(() => {
  calls.length = 0;
});

describe('turning the phone calendar copy off', () => {
  it('records "off" on the device before the setting changes and before the removal', async () => {
    await disablePhoneCalendar();
    expect(calls).toEqual(['setEnabled:false', 'setting:false', 'removeAll']);
  });

  it('records "on" before the setting changes', async () => {
    expect(await enablePhoneCalendar()).toBe(true);
    expect(calls.slice(0, 2)).toEqual(['setEnabled:true', 'setting:true']);
  });
});
