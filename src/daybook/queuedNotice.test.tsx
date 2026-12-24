// @vitest-environment jsdom
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { newEntry, notifyQueued } from '@/store/outbox';
import { useUi } from '@/store/ui';
import { useQueuedNotice } from './OutboxUi';

function Notice() {
  useQueuedNotice();
  return h('p', null, 'ready');
}

it('says once that a change is kept, and every time that one could not be', async () => {
  const toast = vi.spyOn(useUi.getState(), 'toast').mockReturnValue(undefined as never);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  root.render(h(Notice));
  await vi.waitFor(() => expect(host.textContent).toBe('ready'));
  const entry = newEntry({ accountId: 'a', calendarId: 'a|work', url: 'https://dav.example.org/a.ics', change: { type: 'delete' }, at: 1 });
  await vi.waitFor(() => {
    notifyQueued(entry, true);
    expect(toast).toHaveBeenCalledTimes(1);
  });
  notifyQueued(entry, true);
  notifyQueued(entry, false);
  notifyQueued(entry, false);
  expect(toast.mock.calls.map(([text, kind]) => [text.split('.')[0], kind])).toEqual([
    ['Saved on this device', 'info'],
    ['This change couldn’t be saved on this device', 'error'],
    ['This change couldn’t be saved on this device', 'error'],
  ]);
  root.unmount();
});
