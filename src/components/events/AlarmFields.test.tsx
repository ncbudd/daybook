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
