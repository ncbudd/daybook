// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useUi } from '@/store/ui';
import { Modal, closeTopModal, isModalOpen } from './Modal';
import { ConfirmDialog, ScopeDialog } from './Prompts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out, so every element would count as hidden.
Element.prototype.checkVisibility = () => true;

let app: HTMLElement;
let root: Root;

const frame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
const render = async (node: ReactNode) => {
  await act(async () => root.render(node));
  // The dialog takes the focus on the next frame.
  await frame();
};
const key = (name: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  act(() => void (document.activeElement ?? document.body).dispatchEvent(event));
  return event;
};
const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role="dialog"]')];
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name)!;

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><button id="opener">Open</button></div><div id="toasts" class="fixed" style="z-index: 70"><button>Undo</button></div><aside inert></aside>';
  app = document.getElementById('app')!;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  expect(isModalOpen()).toBe(false);
});

describe('Modal', () => {
  it('makes the page behind it inert and releases it again', async () => {
    const toasts = document.getElementById('toasts')!;
    const aside = document.querySelector('aside')!;
    await render(h(Modal, { open: true, onClose: () => {}, title: 'One', children: 'Text' }));
    expect(app.hasAttribute('inert')).toBe(true);
    // Painted above the dialog, so still in use.
    expect(toasts.hasAttribute('inert')).toBe(false);
    expect(dialogs()[0].closest('[inert]')).toBeNull();

    await render(null);
    expect(app.hasAttribute('inert')).toBe(false);
    // Inert before the dialog opened: not this module's to release.
    expect(aside.hasAttribute('inert')).toBe(true);
  });

  it('leaves only the top dialog of a stack usable', async () => {
    const second = (open: boolean) => h(Modal, { open, onClose: () => {}, title: 'Two', children: 'Text' });
    await render(h('div', null, h(Modal, { open: true, onClose: () => {}, title: 'One', children: 'Text' }), second(true)));
    const [one, two] = dialogs();
    expect(one.closest('[inert]')).not.toBeNull();
    expect(two.closest('[inert]')).toBeNull();

    await render(h('div', null, h(Modal, { open: true, onClose: () => {}, title: 'One', children: 'Text' }), second(false)));
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0].closest('[inert]')).toBeNull();
    expect(app.hasAttribute('inert')).toBe(true);
  });

  it('moves the focus in and gives it back', async () => {
    const opener = document.getElementById('opener')!;
    opener.focus();
    await render(h(Modal, { open: true, onClose: () => {}, title: 'One', initialFocus: '#name', children: h('input', { id: 'name' }) }));
    expect(document.activeElement?.id).toBe('name');
    await render(null);
    expect(document.activeElement).toBe(opener);
  });

  it('falls back to the panel when the element to focus is missing', async () => {
    await render(h(Modal, { open: true, onClose: () => {}, title: 'One', initialFocus: '#missing', children: 'Text' }));
    expect(document.activeElement).toBe(dialogs()[0]);
  });

  it('keeps Tab inside', async () => {
    await render(h(Modal, { open: true, onClose: () => {}, title: 'One', footer: h('button', null, 'Save'), children: h('input', { id: 'name' }) }));
    const close = button('Close');
    const save = button('Save');

    // From the panel itself backwards: to the last stop.
    expect(document.activeElement).toBe(dialogs()[0]);
    expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(save);

    expect(key('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);

    expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(save);

    // In the middle the browser moves the focus itself.
    document.getElementById('name')!.focus();
    expect(key('Tab').defaultPrevented).toBe(false);
    expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(false);

    // Focus that got out (a click on a toast) comes back with the next Tab.
    document.querySelector<HTMLElement>('#toasts button')!.focus();
    expect(key('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(close);
  });

  it('skips what Tab cannot reach', async () => {
    await render(
      h(Modal, {
        open: true,
        onClose: () => {},
        dismissible: false,
        children: h(
          'form',
          null,
          h('input', { type: 'radio', name: 'scope', id: 'a', defaultChecked: true }),
          h('input', { type: 'radio', name: 'scope', id: 'b' }),
          h('button', { disabled: true }, 'Off'),
          h('span', { tabIndex: -1 }, 'Text'),
        ),
      }),
    );
    document.getElementById('a')!.focus();
    // The only stop: Tab stays on it in both directions.
    expect(key('Tab').defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe('a');
    expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(document.activeElement?.id).toBe('a');
  });

  it('closes on Escape, the backdrop and the close button', async () => {
    const onClose = vi.fn();
    await render(h(Modal, { open: true, onClose, title: 'One', children: 'Text' }));
    key('Escape');
    act(() => void dialogs()[0].parentElement!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    act(() => button('Close').click());
    expect(onClose).toHaveBeenCalledTimes(3);
    // A press inside the panel is not a press on the backdrop.
    act(() => void dialogs()[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('leaves Escape to a dropdown that is open inside it', async () => {
    const onClose = vi.fn();
    await render(h(Modal, { open: true, onClose, title: 'One', children: h('input', { id: 'time', 'aria-expanded': true }) }));
    document.getElementById('time')!.focus();
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('cannot be dismissed when it has to be answered', async () => {
    const onClose = vi.fn();
    await render(h(Modal, { open: true, onClose, dismissible: false, title: 'Notice', children: h('button', null, 'Continue') }));
    expect(button('Close')).toBeUndefined();
    key('Escape');
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => void dialogs()[0].parentElement!.dispatchEvent(press));
    // Prevented, so the press does not take the focus out of the dialog.
    expect(press.defaultPrevented).toBe(true);
    expect(closeTopModal()).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
    expect(isModalOpen()).toBe(true);
  });
});

describe('closeTopModal', () => {
  it('closes one layer at a time, from the top', async () => {
    expect(closeTopModal()).toBe(false);
    const closed: string[] = [];
    const modal = (name: string, open: boolean) => h(Modal, { key: name, open, onClose: () => closed.push(name), title: name, children: 'Text' });
    await render(h('div', null, modal('one', true), modal('two', true)));
    expect(closeTopModal()).toBe(true);
    expect(closed).toEqual(['two']);
    await render(h('div', null, modal('one', true), modal('two', false)));
    expect(closeTopModal()).toBe(true);
    expect(closed).toEqual(['two', 'one']);
  });

  it('does not reach under a dialog that has to be answered', async () => {
    const onClose = vi.fn();
    await render(
      h('div', null, h(Modal, { open: true, onClose, title: 'Under', children: 'Text' }), h(Modal, { open: true, dismissible: false, title: 'Notice', children: 'Text' })),
    );
    expect(closeTopModal()).toBe(false);
    key('Escape');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ConfirmDialog', () => {
  const ask = (title: string, danger = false) => useUi.getState().confirm({ title, message: `${title}?`, confirmLabel: `Yes, ${title}`, danger });
  const shown = () => dialogs().map((d) => d.querySelector('h2')!.textContent);

  it('starts a dangerous prompt on Cancel and a harmless one on its button', async () => {
    await render(h(ConfirmDialog));
    let answer = ask('delete', true);
    await frame();
    expect(document.activeElement).toBe(button('Cancel'));
    act(() => button('Yes, delete').click());
    await expect(answer).resolves.toBe(true);

    answer = ask('save');
    await frame();
    expect(document.activeElement).toBe(button('Yes, save'));
    act(() => void closeTopModal());
    await expect(answer).resolves.toBe(false);
    expect(shown()).toEqual([]);
  });

  it('asks one question after another', async () => {
    document.getElementById('opener')!.focus();
    await render(h(ConfirmDialog));
    const first = ask('first', true);
    const second = ask('second', true);
    const third = ask('third');
    await frame();
    expect(shown()).toEqual(['first']);

    const yes = button('Yes, first');
    act(() => yes.click());
    // A second click on the button that is going away answers nothing else.
    act(() => yes.click());
    await expect(first).resolves.toBe(true);
    await frame();
    expect(shown()).toEqual(['second']);
    // The next question opens afresh: on Cancel again, not on the spot just clicked.
    expect(document.activeElement).toBe(button('Cancel'));

    key('Escape');
    await expect(second).resolves.toBe(false);
    await frame();
    expect(shown()).toEqual(['third']);

    act(() => button('Yes, third').click());
    await expect(third).resolves.toBe(true);
    expect(shown()).toEqual([]);
    expect(useUi.getState().confirmPrompt).toBeNull();
    // Back where the first question was asked from.
    expect(document.activeElement?.id).toBe('opener');
  });
});

describe('ScopeDialog, askScope, and dismissToasts', () => {
  it('submits the selected scope on form submit, autoFocuses the checked radio, and resets per prompt', async () => {
    await render(h(ScopeDialog));
    const first = useUi.getState().askScope('edit', true);
    await frame();
    const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(document.activeElement).toBe(radios()[0]);
    act(() => radios()[2].click());
    expect(radios()[2].checked).toBe(true);
    // Asking a second scope cancels the first and mounts a fresh form reset to 'single'.
    const second = useUi.getState().askScope('delete', false);
    await expect(first).resolves.toBeNull();
    await frame();
    expect(radios()).toHaveLength(2);
    expect(radios()[0].checked).toBe(true);
    act(() => {
      document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await expect(second).resolves.toBe('single');
    expect(useUi.getState().scopePrompt).toBeNull();
  });

  it('does not let a stale scopePrompt.resolve clear a newer scopePrompt', async () => {
    const p1 = useUi.getState().askScope('edit', true);
    const oldPrompt = useUi.getState().scopePrompt!;
    const p2 = useUi.getState().askScope('delete', false);
    await expect(p1).resolves.toBeNull();
    const newPrompt = useUi.getState().scopePrompt!;
    oldPrompt.resolve('all');
    expect(useUi.getState().scopePrompt).toBe(newPrompt);
    newPrompt.resolve('single');
    await expect(p2).resolves.toBe('single');
    expect(useUi.getState().scopePrompt).toBeNull();
  });

  it('clears timers in dismissToasts', () => {
    vi.useFakeTimers();
    const before = vi.getTimerCount();
    useUi.getState().toast('Saved', 'success', undefined, 'my-tag');
    expect(vi.getTimerCount()).toBe(before + 1);
    useUi.getState().dismissToasts('my-tag');
    expect(vi.getTimerCount()).toBe(before);
    expect(useUi.getState().toasts.some((t) => t.tag === 'my-tag')).toBe(false);
    vi.useRealTimers();
  });

  it('sanitizes customDays and defaultView when merging persisted settings', async () => {
    const items = new Map<string, string>();
    items.set('calendar.settings', JSON.stringify({ version: 6, state: { customDays: 99, defaultView: 'bogus' } }));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    });
    vi.resetModules();
    const { useSettings, DEFAULT_SETTINGS } = await import('@/store/settings');
    expect(useSettings.getState().customDays).toBe(14);
    expect(useSettings.getState().defaultView).toBe(DEFAULT_SETTINGS.defaultView);
    items.set('calendar.settings', JSON.stringify({ version: 6, state: { customDays: 0, defaultView: 'month' } }));
    vi.resetModules();
    const mod2 = await import('@/store/settings');
    expect(mod2.useSettings.getState().customDays).toBe(2);
    expect(mod2.useSettings.getState().defaultView).toBe('month');
    vi.unstubAllGlobals();
    vi.resetModules();
  });
});

describe('Escape in a dialog', () => {
  it("is taken: the web view's own answer to it would take the focus out of the field it goes back to", async () => {
    await render(h(Modal, { open: true, onClose: () => {}, title: 'One', children: 'Text' }));
    expect(key('Escape').defaultPrevented).toBe(true);
  });
});
