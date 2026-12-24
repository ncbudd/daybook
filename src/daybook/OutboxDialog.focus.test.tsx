// @vitest-environment jsdom
// Several changes to decide on, one after the other, with the keyboard.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useData } from '@/store/data';
import { useOutbox, type OutboxEntry } from '@/store/outbox';
import { OutboxDialog } from './OutboxUi';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const failed = (id: string): OutboxEntry => ({ id, accountId: 'a', calendarId: 'c', url: id, kind: 'update', etag: '', at: 1, state: 'failed', error: 'no', data: `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:${id}\r\nEND:VEVENT\r\nEND:VCALENDAR` });
let root: Root | null = null;

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  useOutbox.setState({ entries: [failed('Gym'), failed('Dentist')] });
  useData.setState({ accounts: [], discardChange: async (id: string) => useOutbox.setState((s) => ({ entries: s.entries.filter((e) => e.id !== id) })) } as never);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  useOutbox.setState({ entries: [] });
});

it('goes on to the next change once one is decided', async () => {
  const onClose = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => root!.render(h(OutboxDialog, { onClose })));
  const discard = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Discard my change')!;
  discard.focus();
  await act(async () => discard.click());
  expect(document.querySelectorAll('li')).toHaveLength(1);
  expect(document.querySelector('li')!.textContent).toContain('Dentist');
  expect(document.querySelector('li')!.contains(document.activeElement)).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});
