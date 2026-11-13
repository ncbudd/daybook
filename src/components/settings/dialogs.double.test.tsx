// @vitest-environment jsdom
// Enter in a field submits the form again while the first save is on its way: one calendar, one feed.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_ACCOUNT_ID, useData } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { CalendarDialog } from './CalendarDialog';
import { SubscriptionDialog } from './SubscriptionDialog';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  useSettings.setState({ ...DEFAULT_SETTINGS });
  useData.setState({ accounts: [{ id: LOCAL_ACCOUNT_ID, kind: 'local', name: 'On this device', useProxy: false }], calendars: [] });
  useUi.setState({ toasts: [], calendarDialog: null, subscriptionDialog: false });
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function draw(element: Parameters<Root['render']>[0]) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(element));
}
const setValue = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const submit = () => act(async () => void document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

describe('submitting a dialog twice', () => {
  it('creates one calendar', async () => {
    let finish!: (v: { id: string }) => void;
    const createCalendar = vi.fn(() => new Promise<{ id: string }>((r) => (finish = r)));
    useData.setState({ createCalendar } as never);
    useUi.setState({ calendarDialog: { calendarId: undefined, kind: 'events' } });
    draw(h(CalendarDialog));
    setValue(document.querySelector<HTMLInputElement>('form input')!, 'Trips');
    await submit();
    await submit();
    expect(createCalendar).toHaveBeenCalledTimes(1);
    await act(async () => finish({ id: 'local|trips' }));
  });

  it('adds one feed', async () => {
    let finish!: () => void;
    const addSubscription = vi.fn(() => new Promise<void>((r) => (finish = r)));
    useData.setState({ addSubscription } as never);
    useUi.setState({ subscriptionDialog: true });
    draw(h(SubscriptionDialog));
    setValue(document.querySelector<HTMLInputElement>('form input')!, 'https://example.org/feed.ics');
    await submit();
    await submit();
    expect(addSubscription).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});
