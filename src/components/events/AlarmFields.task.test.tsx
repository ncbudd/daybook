// @vitest-environment jsdom
// A task's reminder at 0 reads "At due time"; an event's keeps "At time of event".
import { act, createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '@/store/settings';
import { AlarmFields } from './AlarmFields';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  useSettings.setState({ language: 'en' });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function draw(task: boolean) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  flushSync(() => root!.render(h(AlarmFields, { alarms: [0, 15], allDay: false, onChange: () => {}, task })));
  return host.textContent ?? '';
}

describe('AlarmFields wording', () => {
  it('says "At due time" for a task', () => {
    const text = draw(true);
    expect(text).toContain('At due time');
    expect(text).not.toContain('event');
  });

  it('keeps "At time of event" for an event', () => {
    const text = draw(false);
    expect(text).toContain('At time of event');
    expect(text).not.toContain('At due time');
  });
});
