// @vitest-environment jsdom
import { act, createElement as h, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EventData } from '@/lib/ical/types';
import { useData } from '@/store/data';
import { useSettings } from '@/store/settings';
import { ParticipantsRow } from './EventFields';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});

beforeEach(() => {
  useSettings.setState({});
  useData.setState({ accounts: [], calendars: [] });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function baseEvent(): EventData {
  return {
    uid: 'u1',
    title: 'Sync',
    start: new Date(2026, 9, 14, 9),
    end: new Date(2026, 9, 14, 10),
    allDay: false,
    timezone: 'floating',
    location: '',
    description: '',
    busy: true,
    alarms: [],
    attendees: [],
    categories: [],
  };
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('ParticipantsRow submit and Ctrl+Enter', () => {
  it('commits a valid pending email on Ctrl+Enter before submitting the form', async () => {
    const saved: string[][] = [];
    function Form() {
      const [data, setData] = useState<EventData>(baseEvent);
      return h(
        'form',
        {
          onSubmit: (e: Event) => {
            e.preventDefault();
            saved.push(data.attendees.map((a) => a.email));
          },
        },
        h(ParticipantsRow, { data, set: (p) => setData((d) => ({ ...d, ...p })), calendarId: 'c1' }),
      );
    }
    act(() => root!.render(h(Form)));
    const input = document.querySelector<HTMLInputElement>('input[type="email"]')!;
    type(input, 'alex@example.com');
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(saved).toEqual([['alex@example.com']]);
  });

  it('flushes a valid pending email on direct form submit before saving', async () => {
    const saved: string[][] = [];
    function Form() {
      const [data, setData] = useState<EventData>(baseEvent);
      return h(
        'form',
        {
          onSubmit: (e: Event) => {
            e.preventDefault();
            saved.push(data.attendees.map((a) => a.email));
          },
        },
        h(ParticipantsRow, { data, set: (p) => setData((d) => ({ ...d, ...p })), calendarId: 'c1' }),
      );
    }
    act(() => root!.render(h(Form)));
    const input = document.querySelector<HTMLInputElement>('input[type="email"]')!;
    const form = document.querySelector('form')!;
    type(input, 'sam@example.com');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(saved).toEqual([['sam@example.com']]);
  });
});
