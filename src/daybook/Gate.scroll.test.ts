// @vitest-environment jsdom
// The body never scrolls, so a page that can be taller than the screen has to do it itself.
import { readFileSync } from 'node:fs';
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { LoginScreen } from './Gate';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

it('lets the sign-in page scroll on a low screen', () => {
  expect(readFileSync('src/styles/index.css', 'utf8')).toMatch(/\nbody \{[^}]*overflow: hidden;/);
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(h(LoginScreen, { onSignedIn: () => {} })));
  const page = document.querySelector('main')!.parentElement!;
  // No taller than the screen, and centred by margins, which keep the top in reach.
  expect(page.className.split(' ')).toEqual(expect.arrayContaining(['h-full', 'overflow-y-auto']));
  expect(page.className).not.toContain('items-center');
});
