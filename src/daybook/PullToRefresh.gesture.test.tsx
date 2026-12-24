// @vitest-environment jsdom
// Pulling the calendar down refreshes when the finger lets go, not when the system takes the touch or a second finger lands.
import { act, createElement as h, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useData } from '@/store/data';
import { PullToRefresh } from './PullToRefresh';

vi.mock('./contacts', () => ({ loadContacts: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const syncAccount = vi.fn(() => Promise.resolve());

function Page() {
  const main = useRef<HTMLElement>(null);
  return h('main', { ref: main }, h(PullToRefresh, { root: main }));
}

beforeEach(async () => {
  syncAccount.mockClear();
  useData.setState({ accounts: [{ id: 'local', kind: 'local', name: 'Local', useProxy: false }], syncAccount } as never);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
  await act(async () => root!.render(h(Page)));
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

const touch = (type: string, ...ys: number[]) =>
  act(async () => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'touches', { value: ys.map((clientY) => ({ clientX: 100, clientY })) });
    document.querySelector('main')!.dispatchEvent(e);
  });
const arrow = () => document.querySelector('[role="status"]');

it('refreshes when the finger lets go past the mark', async () => {
  await touch('touchstart', 100);
  await touch('touchmove', 300);
  await touch('touchend');
  expect(syncAccount).toHaveBeenCalledOnce();
});

it('does nothing when the system takes the touch away', async () => {
  await touch('touchstart', 100);
  await touch('touchmove', 300);
  expect(arrow()).not.toBeNull();
  await touch('touchcancel');
  expect(syncAccount).not.toHaveBeenCalled();
  expect(arrow()).toBeNull();
});

it('gives up when a second finger lands', async () => {
  await touch('touchstart', 100);
  await touch('touchmove', 300);
  await touch('touchstart', 300, 200);
  expect(arrow()).toBeNull();
  await touch('touchend', 200);
  await touch('touchend');
  expect(syncAccount).not.toHaveBeenCalled();
});
