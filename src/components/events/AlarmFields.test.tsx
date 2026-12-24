// @vitest-environment jsdom
import { createElement as h, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '@/store/settings';
import { AlarmFields } from './AlarmFields';

let root: Root | null = null;

beforeEach(() => useSettings.setState({}));

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
});

function render(alarms: number[]) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  flushSync(() => root!.render(h(AlarmFields, { alarms, allDay: false, onChange: () => {} })));
  return document.body.textContent ?? '';
}

describe('AlarmFields', () => {
  it('offers another notification up to five', () => {
    expect(render([0, 5, 10, 15])).toContain('Add notification');
  });

  it('says so at five, and keeps more that another app wrote', () => {
    const text = render([0, 5, 10, 15, 30, 60, 120]);
    expect(text).not.toContain('Add notification');
    expect(text).toContain('An event or a task can have up to 5 notifications.');
    expect(document.querySelectorAll('[aria-label^="Remove notification"]')).toHaveLength(7);
  });

  it('resets custom editing index when adding a notification sorts the list', () => {
    function Harness() {
      const [alarms, setAlarms] = useState([15]);
      return h(AlarmFields, { alarms, allDay: false, onChange: setAlarms });
    }
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(Harness)));
    // Switch row 0 (15m) to Custom (45m).
    const select = document.querySelector<HTMLSelectElement>('select')!;
    flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, '-1');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(document.querySelector('input[type="number"]')).not.toBeNull();
    // Click "Add notification" which inserts 0 before 45: row 0 (0m preset) must render as a select, not custom input!
    const addBtn = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Add notification'))!;
    flushSync(() => addBtn.click());
    const selects = document.querySelectorAll('select');
    // Row 0 is preset select (0), row 1 is custom unit select (minutes).
    expect(selects[0].value).toBe('0');
  });
});

describe('a reminder of the user\'s own length', () => {
  function mount(first: number[]) {
    let now = first;
    function Harness() {
      const [alarms, setAlarms] = useState(first);
      now = alarms;
      return h(AlarmFields, { alarms, allDay: false, onChange: setAlarms });
    }
    root = createRoot(document.body.appendChild(document.createElement('div')));
    flushSync(() => root!.render(h(Harness)));
    return () => now;
  }
  const set = (el: HTMLInputElement | HTMLSelectElement, value: string) =>
    flushSync(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
      el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    });

  it('keeps the unit while the number is typed: 7 on the way to 75 days is not a week', () => {
    const alarms = mount([75 * 1440]);
    const number = () => document.querySelector<HTMLInputElement>('input[type="number"]')!;
    const unit = () => document.querySelector<HTMLSelectElement>('select[aria-label="Unit"]') ?? [...document.querySelectorAll('select')].at(-1)!;
    const days = unit().value;
    flushSync(() => number().focus());
    set(number(), '7');
    expect(unit().value).toBe(days);
    expect(alarms()).toEqual([7 * 1440]);
    set(number(), '75');
    expect(alarms()).toEqual([75 * 1440]);
  });

  it('puts the keyboard in the number once "Custom" is chosen, where the list it was on has gone', () => {
    mount([15]);
    const list = document.querySelector('select')!;
    list.focus();
    set(list, '-1');
    expect(document.activeElement).toBe(document.querySelector('input[type="number"]'));
  });

  it('leaves the keyboard on "Add notification" when the last one is removed', () => {
    const now = mount([15]);
    const remove = document.querySelector<HTMLButtonElement>('[aria-label^="Remove notification"]')!;
    remove.focus();
    flushSync(() => remove.click());
    expect(now()).toEqual([]);
    expect(document.activeElement).toBe([...document.querySelectorAll('button')].find((b) => b.textContent === 'Add notification'));
  });

  it('lists one after the start as it is, without a field that cannot say it', () => {
    mount([-15]);
    expect(document.querySelector('input[type="number"]')).toBeNull();
    expect(document.querySelector('select')!.value).toBe('-15');
  });
});
