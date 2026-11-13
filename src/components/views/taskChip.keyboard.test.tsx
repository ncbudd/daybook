// @vitest-environment jsdom
// A task drawn in the calendar is a stop for the keyboard, and Enter or Space on it opens its card (the click of a button).
import { createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TaskChip } from './EventChip';

let root: Root | null = null;
afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
});

function draw(props: Record<string, unknown>, onOpen: () => void) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h('div', { 'data-task': '', onClick: onOpen }, h(TaskChip, { title: 'Pay rent', color: '#0a7268', completed: false, onToggle: () => {}, ...props }))));
}

describe('TaskChip', () => {
  for (const dense of [false, true]) {
    it(`has a button for its title that opens the task (${dense ? 'phone' : 'computer'})`, () => {
      const open = vi.fn();
      draw({ dense }, open);
      const title = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Pay rent' && b.getAttribute('role') !== 'checkbox')!;
      expect(title).toBeDefined();
      expect(title.tabIndex).toBe(0);
      flushSync(() => title.click());
      expect(open).toHaveBeenCalledTimes(1);
    });
  }

  it('is no stop in a drag preview', () => {
    draw({ dense: true, preview: true }, () => {});
    expect(document.querySelector('button')).toBeNull();
  });
});
