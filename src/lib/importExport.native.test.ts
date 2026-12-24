// @vitest-environment jsdom
// Daybook (Android): a download link does nothing in the app's web view, so an export goes to the system's "save as" screen.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const save = vi.hoisted(() => vi.fn());
vi.mock('./platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('@/lib/platform', () => ({ isNative: true, transportFor: () => ({}) }));
vi.mock('@capacitor/core', async (orig) => ({ ...(await orig<typeof import('@capacitor/core')>()), registerPlugin: (name: string) => (name === 'SaveFile' ? { save } : {}) }));

import { useUi } from '@/store/ui';
import { downloadText } from './importExport';

const toasts = () => useUi.getState().toasts.map((x) => [x.kind, x.message]);
beforeEach(() => {
  save.mockReset();
  useUi.setState({ toasts: [] });
});

describe('saving a file in the Android app', () => {
  it('hands the text to the system and says where it stands', async () => {
    save.mockResolvedValue({ saved: true });
    downloadText('Home.ics', 'BEGIN:VCALENDAR', 'text/calendar');
    expect(save).toHaveBeenCalledWith({ name: 'Home.ics', text: 'BEGIN:VCALENDAR', type: 'text/calendar' });
    await vi.waitFor(() => expect(toasts()).toEqual([['success', 'Saved Home.ics']]));
  });

  it('says nothing when the screen was left, and why when it failed', async () => {
    save.mockResolvedValueOnce({ saved: false });
    downloadText('Home.ics', 'x', 'text/calendar');
    await Promise.resolve();
    expect(toasts()).toEqual([]);
    save.mockRejectedValueOnce(new Error('No space left'));
    downloadText('Home.ics', 'x', 'text/calendar');
    await vi.waitFor(() => expect(toasts()).toEqual([['error', 'No space left']]));
  });
});
