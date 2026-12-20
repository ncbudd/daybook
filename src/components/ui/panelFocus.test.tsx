// @vitest-environment jsdom
import { act, createElement as h, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';
import { usePanelFocus } from './panelFocus';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.checkVisibility = () => true;
});

beforeEach(() => {
  document.body.innerHTML = '<button id="opener">Opener</button><div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function Panel({ onClose, autoFocusInput = false, withModal = false, expanded = false }: { onClose: () => void; autoFocusInput?: boolean; withModal?: boolean; expanded?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  usePanelFocus(ref, onClose);
  return h(
    'div',
    null,
    h(
      'div',
      { ref, 'data-panel': '' },
      h('input', { id: 'title', autoFocus: autoFocusInput, 'aria-expanded': expanded ? 'true' : undefined }),
      h('button', { id: 'save' }, 'Save'),
    ),
    withModal && h(Modal, { open: true, onClose: () => {}, title: 'Confirm', children: h('button', { id: 'modal-btn' }, 'Yes') }),
  );
}

describe('usePanelFocus', () => {
  it('does not steal focus from an autoFocus child inside the panel', () => {
    const onClose = vi.fn();
    act(() => root!.render(h(Panel, { onClose, autoFocusInput: true })));
    expect(document.activeElement?.id).toBe('title');
  });

  it('bails out of Escape when a Modal is open over the panel', () => {
    const onClose = vi.fn();
    act(() => root!.render(h(Panel, { onClose, withModal: true })));
    act(() => {
      document.getElementById('title')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('bails out of Escape when focus is on an expanded combobox inside the panel', () => {
    const onClose = vi.fn();
    act(() => root!.render(h(Panel, { onClose, expanded: true })));
    const input = document.getElementById('title') as HTMLInputElement;
    input.focus();
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
