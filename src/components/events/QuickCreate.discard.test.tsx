// @vitest-environment jsdom
// Quick Create asks before it throws away what was typed (as the full editor does), also for Back; empty, it closes at once.
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { handleBackButton } from '@/components/onboarding/back';
import { LOCAL_ACCOUNT_ID, useData, type Calendar } from '@/store/data';
import { DEFAULT_SETTINGS, useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { EventEditor } from './EventEditor';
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
  useUi.setState({ quickCreate: null, eventEditor: null, confirmPrompt: null });
  document.body.innerHTML = '';
});

// The press outside is waited out for a tenth of a second (swallowClick): not after the page of this file is gone.
afterAll(() => new Promise((done) => setTimeout(done, 150)));

async function open() {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(h('div', null, h(QuickCreate), h(EventEditor))));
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

  it('an event opened again after its save was refused is not thrown away without asking', async () => {
    await open();
    // As quick add leaves it: what was typed is all there is, nothing changed since.
    const { newEventDraft } = await import('@/lib/actions');
    const draft = newEventDraft(new Date(2026, 9, 14, 12))!;
    draft.data.title = 'Lunch with Sam';
    await act(async () => useUi.getState().openEventEditor({ ...draft, draft: { data: draft.data, calendarId: draft.calendarId } }));
    await act(async () => void document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(useUi.getState().eventEditor).not.toBeNull();
  });

  it('asks only: the button pressed outside is not pressed as well', async () => {
    await open();
    await type('Dentist');
    const settings = document.body.appendChild(document.createElement('button'));
    let pressed = 0;
    settings.addEventListener('click', () => pressed++);
    const click = () => settings.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    await act(async () => {
      settings.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      click();
    });
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(pressed).toBe(0);
    // Only that one click.
    click();
    expect(pressed).toBe(1);
  });

  it('leaves a toast usable, its Undo above all', async () => {
    await open();
    await type('Dentist');
    const toast = document.body.appendChild(document.createElement('div'));
    toast.dataset.toast = 'info';
    await act(async () => void toast.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })));
    expect(useUi.getState().confirmPrompt).toBeNull();
    expect(useUi.getState().quickCreate).not.toBeNull();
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

describe('More options', () => {
  async function more() {
    await act(async () => [...document.querySelectorAll('button')].find((b) => b.textContent === 'More options')!.click());
    expect(useUi.getState().eventEditor).not.toBeNull();
    await act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  }

  it('asks in the full editor before what was typed here is thrown away', async () => {
    await open();
    await type('Dentist');
    await more();
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(useUi.getState().eventEditor).not.toBeNull();
  });

  it('closes the full editor at once when nothing was typed in either', async () => {
    await open();
    await more();
    expect(useUi.getState().confirmPrompt).toBeNull();
    expect(useUi.getState().eventEditor).toBeNull();
  });
});

describe('Quick Create over the grid', () => {
  /** A press on an event in the grid; what the grid saw of it. */
  async function press() {
    const grid = document.body.appendChild(document.createElement('div'));
    grid.className = 'time-grid-bg';
    const chip = grid.appendChild(document.createElement('button'));
    const seen: string[] = [];
    for (const type of ['pointerdown', 'click']) grid.addEventListener(type, () => seen.push(type));
    await act(async () => {
      chip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      chip.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    });
    return { seen, chip };
  }

  it('asks before a press on the grid throws away what was typed, and keeps the press from it', async () => {
    await open();
    await type('Dentist');
    const { seen, chip } = await press();
    expect(seen).toEqual([]);
    expect(useUi.getState().confirmPrompt).not.toBeNull();
    expect(useUi.getState().quickCreate).not.toBeNull();
    // Only that click: the next one goes through.
    chip.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(seen).toEqual(['click']);
  });

  it('leaves the press to the grid while nothing was typed', async () => {
    await open();
    expect((await press()).seen).toEqual(['pointerdown', 'click']);
    expect(useUi.getState().confirmPrompt).toBeNull();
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
