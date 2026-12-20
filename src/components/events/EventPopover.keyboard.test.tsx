// @vitest-environment jsdom
// The desktop popover: opened with the keyboard it takes the focus, opened with the mouse it does not.
import { act, createElement as h } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Occurrence } from '@/lib/ical/types';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { Modal } from '@/components/ui/Modal';
import { EventPopover } from './EventPopover';

vi.mock('@/hooks/useCalendarData', () => ({
  useCalendarMap: () => new Map([['work', { id: 'work', name: 'Work', color: '#0a7268', readOnly: false }]]),
  getParsedObject: () => ({}),
  currentOccurrence: () => undefined,
  selfEmailsFor: () => new Set<string>(),
}));
vi.mock('@/lib/ical/events', () => ({
  eventDataFor: () => ({ title: 'Standup', location: '', description: '', url: undefined, attendees: [], organizer: undefined, alarms: [], allDay: false, busy: true, timezone: 'floating', rrule: undefined }),
}));

const occurrence = { key: 'standup', objectUrl: 'standup', calendarId: 'work', title: 'Standup', start: new Date(2026, 9, 14, 9), end: new Date(2026, 9, 14, 10), allDay: false } as Occurrence;
let root: Root | null = null;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.setPointerCapture = () => {};
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  useSettings.setState({});
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(() => {
  root?.unmount();
  root = null;
  useUi.setState({ popover: null });
});

const open = (viaKeyboard?: boolean) => {
  useUi.setState({ popover: { occurrence, anchor: { x: 0, y: 0, width: 10, height: 10 }, viaKeyboard } });
  flushSync(() => root!.render(h(EventPopover)));
};

describe('the event popover on a desktop', () => {
  it('takes the keyboard focus when opened from the keyboard, and gives it back on Escape', async () => {
    const chip = document.body.appendChild(document.createElement('button'));
    chip.focus();
    open(true);
    const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement;
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog()));
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(useUi.getState().popover).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(chip));
  });

  it('leaves the focus alone when opened with the mouse', async () => {
    const chip = document.body.appendChild(document.createElement('button'));
    chip.focus();
    open(false);
    await new Promise((r) => setTimeout(r, 80));
    expect(document.activeElement).toBe(chip);
  });

  it('ignores Escape when defaultPrevented or when a Modal is open', () => {
    open(false);
    const prevented = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    prevented.preventDefault();
    act(() => void window.dispatchEvent(prevented));
    expect(useUi.getState().popover).not.toBeNull();

    // Open a Modal over the popover; Escape must not close the popover underneath.
    const modalHost = document.body.appendChild(document.createElement('div'));
    const modalRoot = createRoot(modalHost);
    const onModalClose = vi.fn();
    flushSync(() => modalRoot.render(h(Modal, { open: true, dismissible: false, onClose: onModalClose, title: 'Prompt', children: 'Text' })));
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(useUi.getState().popover).not.toBeNull();
    act(() => modalRoot.unmount());
    modalHost.remove();
  });
});
