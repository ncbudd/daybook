// @vitest-environment jsdom
import { createElement as h } from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { DateJump } from './DateJump';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const onGo = vi.fn();

beforeEach(() => {
  onGo.mockReset();
  useSettings.setState({ language: 'en' });
  document.body.innerHTML = '<div id="root"></div>';
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

async function mount() {
  root = createRoot(document.getElementById('root')!);
  await act(async () => root!.render(h(DateJump, { onGo })));
  return document.querySelector<HTMLInputElement>('input')!;
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const submit = (input: HTMLInputElement) => act(async () => void input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
const note = () => document.querySelector('p')!.textContent;

describe('DateJump', () => {
  it('has a labelled field and a hint', async () => {
    const input = await mount();
    expect(document.querySelector(`label[for="${input.id}"]`)?.textContent).toBe('Go to date');
    expect(note()).toBe('Type a date and press Enter');
  });

  it('shows the day it understood as you type and goes there on Enter', async () => {
    const input = await mount();
    await type(input, 'dec 12 2027');
    expect(note()).toBe('Go to Sun, Dec 12, 2027');
    await submit(input);
    expect(onGo).toHaveBeenCalledOnce();
    const d = onGo.mock.calls[0][0] as Date;
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2027, 11, 12]);
  });

  it('says so on Enter when it is not a date, and does not go', async () => {
    const input = await mount();
    await type(input, 'blorp');
    expect(note()).toBe('Type a date and press Enter');
    await submit(input);
    expect(onGo).not.toHaveBeenCalled();
    expect(note()).toBe('That is not a date I can read');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    await type(input, 'tomorrow');
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });
});
