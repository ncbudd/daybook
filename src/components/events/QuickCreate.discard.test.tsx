// @vitest-environment jsdom
// Quick Create asks before it throws away what was typed (as the full editor does), also for Back; empty, it closes at once.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleBackButton } from '@/components/onboarding/back';
import { LOCAL_ACCOUNT_ID, useData, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { QuickCreate } from './QuickCreate';

const PERSONAL = 'local|personal';
const calendar: Calendar = { id: PERSONAL, accountId: LOCAL_ACCOUNT_ID, remoteId: 'personal', name: 'Personal', color: '#2d772a', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) });
  useSettings.setState({ ...DEFAULT_SETTINGS, defaultCalendarId: PERSONAL });
  useData.setState({ accounts: [{ id: LOCAL_ACCOUNT_ID, kind: 'local', name: 'On this device', useProxy: false }], calendars: [calendar] });
  useUi.setState({ quickCreate: null, confirmPrompt: null, toasts: [] });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useUi.setState({ quickCreate: null, confirmPrompt: null });
  document.body.innerHTML = '';
});

async function open() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(h(QuickCreate)));
  await act(async () => useUi.getState().openQuickCreate({ start: new Date(2026, 9, 14, 9), end: new Date(2026, 9, 14, 10), allDay: false }));
}
const title = () => document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title(), value);
    title().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const outside = () => act(async () => void document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })));

describe('Quick Create with something typed', () => {
  it('asks before a press outside closes it, and keeps it while asking', async () => {
    await open();
    await type('Dentist');
    await outside();
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(useUi.getState().quickCreate).not.toBeNull();
    await act(async () => useUi.getState().confirmPrompt!.resolve(true));
    expect(useUi.getState().quickCreate).toBeNull();
  });

  it('stays open when the question is answered no', async () => {
    await open();
    await type('Dentist');
    await outside();
    await act(async () => useUi.getState().confirmPrompt!.resolve(false));
    expect(useUi.getState().quickCreate).not.toBeNull();
  });

  it('asks on the back button too, which is answered', async () => {
    await open();
    await type('Dentist');
    let handled = false;
    await act(async () => void (handled = handleBackButton()));
    expect(handled).toBe(true);
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(useUi.getState().quickCreate).not.toBeNull();
  });
});

describe('Quick Create left empty', () => {
  it('closes at once on a press outside', async () => {
    await open();
    await outside();
    expect(useUi.getState().confirmPrompt).toBeNull();
    expect(useUi.getState().quickCreate).toBeNull();
  });

  it('closes at once on the back button', async () => {
    await open();
    await act(async () => void handleBackButton());
    expect(useUi.getState().confirmPrompt).toBeNull();
    expect(useUi.getState().quickCreate).toBeNull();
  });
});
