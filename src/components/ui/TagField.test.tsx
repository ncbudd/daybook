// @vitest-environment jsdom
import { act, createElement as h, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs } from '@/lib/ical/events';
import type { EventData } from '@/lib/ical/types';
import { useData } from '@/store/data';
import * as tagsModule from '@/daybook/tags';
import { TagField } from './TagField';

let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
});

beforeEach(() => {
  tagsModule.clearTagsCache();
  useData.setState({ calendars: [], objects: {} });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => root?.unmount());
  root = null;
  useData.setState({ calendars: [], objects: {} });
  tagsModule.clearTagsCache();
});

const event = (categories: string[]): EventData => ({
  uid: `u-${Math.random()}`,
  title: 'Item',
  description: '',
  location: '',
  start: new Date(2026, 9, 14, 9),
  end: new Date(2026, 9, 14, 10),
  allDay: false,
  timezone: 'Europe/Berlin',
  alarms: [],
  busy: true,
  attendees: [],
  categories,
});

function loadTags(groups: string[][]) {
  const objects: Record<string, Record<string, { url: string; etag: string; calendarId: string; data: string }>> = { cal1: {} };
  groups.forEach((cats, i) => {
    const url = `local://cal1/${i}.ics`;
    objects.cal1[url] = { url, etag: '"1"', calendarId: 'cal1', data: createEventIcs(event(cats)) };
  });
  useData.setState({ objects });
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function renderForm(initial: string[] = [], opts: { onSubmit?: (tags: string[]) => void; onKeyDownParent?: (e: KeyboardEvent) => void } = {}) {
  let latest = initial;
  let flush: (() => void) | null = null;
  const drafts: boolean[] = [];
  function Form() {
    const [tags, setTags] = useState<string[]>(initial);
    const flushRef = useRef<(() => void) | null>(null);
    latest = tags;
    flush = () => flushRef.current?.();
    return h(
      'div',
      { onKeyDown: (e: React.KeyboardEvent) => opts.onKeyDownParent?.(e.nativeEvent) },
      h(
        'form',
        {
          onSubmit: (e: Event) => {
            e.preventDefault();
            opts.onSubmit?.(tags);
          },
        },
        h(TagField, {
          value: tags,
          onChange: setTags,
          label: 'Tags',
          placeholder: 'Add a tag',
          flushRef,
          onDraftChange: (d) => drafts.push(d),
        }),
        h('button', { type: 'submit' }, 'Save'),
      ),
    );
  }
  act(() => root!.render(h(Form)));
  const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Tags"]')!;
  const form = () => document.querySelector<HTMLFormElement>('form')!;
  return { input, form, tags: () => latest, flush: () => act(() => flush?.()), drafts };
}

describe('TagField chips, editing and limits', () => {
  it('shows chips with screen-reader remove buttons and adds tags on Enter, comma and blur', () => {
    const submitted: string[][] = [];
    const f = renderForm(['work'], { onSubmit: (t) => submitted.push(t) });
    const removeWork = document.querySelector<HTMLButtonElement>('button[aria-label="Remove tag work"]')!;
    expect(removeWork).toBeTruthy();

    // Enter with text adds the tag without submitting the form.
    type(f.input(), '  travel  ');
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(f.tags()).toEqual(['work', 'travel']);
    expect(f.input().value).toBe('');
    expect(submitted).toEqual([]);

    // Comma adds the tag.
    type(f.input(), 'urgent');
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true })));
    expect(f.tags()).toEqual(['work', 'travel', 'urgent']);

    // Leaving the field commits what was typed.
    act(() => f.input().focus());
    type(f.input(), 'reading');
    act(() => void f.input().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(f.tags()).toEqual(['work', 'travel', 'urgent', 'reading']);

    // Removing a tag via keyboard returns focus to the input.
    const removeBtn = document.querySelector<HTMLButtonElement>('button[aria-label="Remove tag travel"]')!;
    removeBtn.focus();
    act(() => removeBtn.click());
    expect(f.tags()).toEqual(['work', 'urgent', 'reading']);
    expect(document.activeElement).toBe(f.input());
  });

  it('splits pasted comma-separated text into multiple tags and removes the last on Backspace in empty input', () => {
    const f = renderForm([]);
    const paste = new Event('paste', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'a, b, c' } });
    act(() => void f.input().dispatchEvent(paste));
    expect(f.tags()).toEqual(['a', 'b', 'c']);
    expect(f.input().value).toBe('');

    // Backspace when empty removes the last tag.
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })));
    expect(f.tags()).toEqual(['a', 'b']);

    // Backspace when text is present does not remove a tag.
    type(f.input(), 'x');
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })));
    expect(f.tags()).toEqual(['a', 'b']);
  });

  it('prevents duplicate tags ignoring case and enforces 20-tag and 60-char limits only on added tags', () => {
    const existingLong = 'z'.repeat(80);
    const f = renderForm([existingLong, 'Work']);
    // Duplicate ignoring case is ignored.
    type(f.input(), 'work');
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(f.tags()).toEqual([existingLong, 'Work']);

    // A newly added tag over 60 chars is capped at 60, while the existing 80-char tag stays untouched.
    type(f.input(), 'a'.repeat(75));
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(f.tags()[0]).toBe(existingLong);
    expect(f.tags()[2]).toHaveLength(60);

    // At most 20 tags can be added.
    const twentyOne = Array.from({ length: 21 }, (_, i) => `old-${i}`);
    act(() => root!.unmount());
    root = createRoot(document.getElementById('root')!);
    const full = renderForm(twentyOne);
    type(full.input(), 'extra');
    act(() => void full.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(full.tags()).toEqual(twentyOne);
  });

  it('still submits, once, after a tag was removed in the same moment another was added', async () => {
    const submitted: string[][] = [];
    const f = renderForm(['work'], { onSubmit: (t) => submitted.push(t) });
    type(f.input(), 'urgent');
    act(() => {
      // A tap on the x: the field loses focus (adds what was typed) and the tag goes, before anything is drawn.
      f.input().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      document.querySelector<HTMLButtonElement>('button[aria-label="Remove tag work"]')!.click();
    });
    expect(f.tags()).toEqual(['urgent']);
    await act(async () => {
      document.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(submitted).toEqual([['urgent']]);
  });

  it('submits on Enter when empty, commits on Ctrl/Cmd+Enter, and flushes on direct form submit', async () => {
    const submitted: string[][] = [];
    const f = renderForm(['work'], { onSubmit: (t) => submitted.push(t) });

    // Enter when empty does not call preventDefault, letting the form submit as in every other field.
    const emptyEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    act(() => void f.input().dispatchEvent(emptyEnter));
    expect(emptyEnter.defaultPrevented).toBe(false);

    // Ctrl+Enter includes what was typed and submits the form.
    type(f.input(), 'urgent');
    await act(async () => {
      f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(submitted).toEqual([['work', 'urgent']]);

    // Cmd+Enter does the same.
    type(f.input(), 'review');
    await act(async () => {
      f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(submitted[1]).toEqual(['work', 'urgent', 'review']);

    // Direct form submit flushes a half-typed tag before submitting.
    type(f.input(), 'followup');
    await act(async () => {
      f.form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(submitted[2]).toEqual(['work', 'urgent', 'review', 'followup']);

    // Blur immediately followed by form submit in the same tick still submits with the newly committed tag.
    type(f.input(), 'final');
    await act(async () => {
      f.input().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      f.form().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(submitted[3]).toEqual(['work', 'urgent', 'review', 'followup', 'final']);
  });
});

describe('TagField suggestions', () => {
  it('computes existing tags only when focused, not on mount or every keystroke', () => {
    loadTags([['Work'], ['Work', 'Workshop'], ['Travel'], ['Café']]);
    const spy = vi.spyOn(tagsModule, 'existingTags');
    const f = renderForm([]);
    expect(spy).not.toHaveBeenCalled();

    act(() => f.input().focus());
    act(() => void f.input().dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
    expect(spy).toHaveBeenCalledTimes(1);

    type(f.input(), 'w');
    type(f.input(), 'wo');
    type(f.input(), 'wor');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('suggests up to 6 matching tags (prefix then contains, fold accents, excluding chosen), supports keyboard/tap/Escape', () => {
    loadTags([
      ['Work'],
      ['Work', 'Workshop'],
      ['Workshop'],
      ['Teamwork'],
      ['Homework'],
      ['Woodwork'],
      ['Working'],
      ['Wording'],
      ['Network'],
      ['Café'],
      ['a, b'],
    ]);
    const parentEscapes: string[] = [];
    const submitted: string[][] = [];
    const f = renderForm(['work'], {
      onSubmit: (t) => submitted.push(t),
      onKeyDownParent: (e) => {
        if (e.key === 'Escape') parentEscapes.push('escaped');
      },
    });
    act(() => f.input().focus());
    act(() => void f.input().dispatchEvent(new FocusEvent('focusin', { bubbles: true })));

    type(f.input(), 'wor');
    const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].map((el) => el.textContent);
    expect(f.input().getAttribute('role')).toBe('combobox');
    expect(f.input().getAttribute('aria-expanded')).toBe('true');
    // Most used prefix match first ('Workshop' x2), then remaining prefix matches, then contains matches, capped at 6.
    expect(options()).toEqual(['Workshop', 'Wording', 'Working', 'Homework', 'Network', 'Teamwork']);

    // Escape closes only the suggestions, not the form.
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(options()).toEqual([]);
    expect(f.input().getAttribute('aria-expanded')).toBe('false');
    expect(parentEscapes).toEqual([]);
    expect(f.input().value).toBe('wor');

    // Accent folding + ArrowDown + Enter picks the suggestion without submitting the form.
    type(f.input(), 'cafe');
    expect(options()).toEqual(['Café']);
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })));
    expect(f.input().getAttribute('aria-activedescendant')).toBeTruthy();
    act(() => void f.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(f.tags()).toEqual(['work', 'Café']);
    expect(submitted).toEqual([]);

    // Tap/click picks a suggestion, preserving a tag that contains an escaped comma.
    type(f.input(), 'a');
    const commaOpt = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((el) => el.textContent === 'a, b')!;
    expect(commaOpt).toBeTruthy();
    act(() => commaOpt.click());
    expect(f.tags()).toEqual(['work', 'Café', 'a, b']);
  });
});
