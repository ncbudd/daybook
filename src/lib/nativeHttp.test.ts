import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { nativeTransport } from './nativeHttp';

const failure = vi.hoisted(() => ({ error: new Error('timeout') as Error & { code?: string } }));
vi.mock('@capacitor/core', () => ({
  registerPlugin: () => ({ request: async () => Promise.reject(failure.error) }),
}));

afterEach(() => {
  useSettings.getState().update({});
});

describe('nativeTransport', () => {
  it('says in the user\'s language that the server could not be reached', async () => {
    await expect(nativeTransport({ method: 'PROPFIND', url: 'https://dav.example.com/cal/' })).rejects.toThrow(/Could not reach dav\.example\.com/);
  });

  it('says how to allow the home network when the phone does not', async () => {
    failure.error = Object.assign(new Error('The local network is not allowed'), { code: 'LOCAL_NETWORK' });
    await expect(nativeTransport({ method: 'PROPFIND', url: 'http://nas.local:5232/' })).rejects.toThrow(/nas\.local:5232 is on your home network.*Nearby devices/);
  });
});
