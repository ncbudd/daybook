// @vitest-environment jsdom
// A series whose start is moved past the day it ends on would have no dates at all: the end goes along.
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import type { RecurrenceRule } from '@/lib/ical/types';
import { RecurrenceFields } from './RecurrenceFields';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let rule: RecurrenceRule | undefined;
let move: (d: Date) => void;

function Form() {
  const [start, setStart] = useState(new Date(2027, 0, 4, 9));
  const [value, setValue] = useState<RecurrenceRule | undefined>({ freq: 'DAILY', interval: 2, until: new Date(2027, 0, 14, 23, 59, 59) });
  rule = value;
  move = setStart;
  return h(RecurrenceFields, { rule: value, start, onChange: (r) => setValue(r) });
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

it('moves the end by as many days when a new event starts after it', () => {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() => root!.render(h(Form)));
  act(() => move(new Date(2027, 0, 8, 9)));
  expect(rule?.until).toEqual(new Date(2027, 0, 14, 23, 59, 59));
  act(() => move(new Date(2027, 0, 20, 9)));
  expect(rule?.until).toEqual(new Date(2027, 0, 26, 23, 59, 59));
});
