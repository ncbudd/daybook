// @vitest-environment jsdom
import { createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { MiniCalendar } from './MiniCalendar';

let root: Root | null = null;

beforeEach(() => {
  useSettings.setState({ weekStartsOn: 1, showWeekNumbers: false });
  document.body.innerHTML = '';
});

afterEach(() => {
  root?.unmount();
  root = null;
  useData.setState({ calendars: [], objects: {} });
});

async function show(props: Partial<Parameters<typeof MiniCalendar>[0]> = {}) {
  const onSelect = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  root.render(h(MiniCalendar, { selected: new Date(2026, 9, 20), onSelect, ...props }));
  await vi.waitFor(() => expect(host.querySelectorAll('button[aria-label*="2026"]').length).toBe(42));
  const day = (n: number) => [...host.querySelectorAll<HTMLButtonElement>('button[aria-label*="October"][aria-label*="2026"]')].find((b) => b.textContent === String(n))!;
  return { host, onSelect, day };
}

const classes = (el: Element) => el.className.split(/\s+/);

describe('MiniCalendar on a touch screen', () => {
  it('makes each day a 44 px target and keeps the drawn day as it is', async () => {
    const { day } = await show();
    const button = day(20);
    // A mouse gets the 28 px circle as before; a finger the whole cell, 44 px tall.
    expect(classes(button)).toEqual(expect.arrayContaining(['h-7', 'w-7', 'rounded-full', 'pointer-coarse:h-11', 'pointer-coarse:w-full']));
    const circle = button.firstElementChild!;
    expect(classes(circle)).toEqual(expect.arrayContaining(['h-7', 'w-7', 'rounded-full']));
    // What a day looks like is drawn on the circle, never on the larger target.
    expect(classes(circle).some((c) => c.startsWith('bg-'))).toBe(true);
    expect(classes(button).some((c) => /^(hover:)?bg-/.test(c))).toBe(false);
    // Every class of the target that is not the desktop circle's applies to a coarse pointer only.
    const desktop = new Set(['group', 'relative', 'flex', 'h-7', 'w-7', 'items-center', 'justify-center', 'rounded-full', 'disabled:pointer-events-none', 'disabled:opacity-30']);
    expect(classes(button).filter((c) => !desktop.has(c) && !c.startsWith('pointer-coarse:'))).toEqual([]);
  });

  it('picks the day from anywhere on the target', async () => {
    const { day, onSelect } = await show();
    (day(14).firstElementChild as HTMLElement).click();
    expect(onSelect).toHaveBeenCalledWith(new Date(2026, 9, 14));
  });

  it('keeps days before the earliest one closed', async () => {
    const { day, onSelect } = await show({ min: new Date(2026, 9, 10) });
    expect(day(9).disabled).toBe(true);
    expect(day(10).disabled).toBe(false);
    day(9).click();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('gives the arrows 44 px on a touch screen only', async () => {
    const { host } = await show();
    for (const name of ['Previous', 'Next']) {
      const arrow = host.querySelector(`button[aria-label="${name}"]`)!;
      expect(classes(arrow)).toContain('pointer-coarse:size-11');
      expect(classes(arrow)).toContain('p-1.5');
    }
  });

  it('shows dots on every visible day for an event spanning multiple months before and after the month', async () => {
    const cal: Calendar = { id: 'c1', accountId: 'a', name: 'Home', color: '#2d772a', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
    const longIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:long-1',
      'DTSTART;VALUE=DATE:20260701',
      'DTEND;VALUE=DATE:20261231',
      'SUMMARY:Long trip',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    useData.setState({ calendars: [cal], objects: { c1: { 'long.ics': { url: 'long.ics', etag: '1', calendarId: 'c1', data: longIcs } } } });
    const { day } = await show({ selected: new Date(2026, 9, 20) });
    // Oct 15 and Oct 28 are both covered by Jul 1 – Dec 31 and must show dots.
    expect(day(15).querySelector('.rounded-full.h-1.w-1')).not.toBeNull();
    expect(day(28).querySelector('.rounded-full.h-1.w-1')).not.toBeNull();
  });
});

describe('MiniCalendar, paging', () => {
  it('keeps a click made the moment it appears', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    // Runs right after the first drawing, before any effect of it.
    const clicked = new Promise<void>((done) => {
      const seen = new MutationObserver(() => {
        const next = host.querySelector<HTMLButtonElement>('button[aria-label="Next"]');
        if (!next) return;
        seen.disconnect();
        next.click();
        done();
      });
      seen.observe(host, { childList: true, subtree: true });
    });
    root = createRoot(host);
    root.render(h(MiniCalendar, { selected: new Date(2026, 9, 20), onSelect: vi.fn() }));
    await clicked;
    await new Promise((r) => setTimeout(r, 50));
    expect(host.textContent).toContain('November');
  });

  it('stays on the month paged to when it is drawn again, and comes back for Today', async () => {
    const selected = new Date(2026, 9, 20);
    const { host } = await show({ selected });
    const next = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label]')].find((b) => /next/i.test(b.getAttribute('aria-label')!))!;
    next.click();
    await vi.waitFor(() => expect(host.textContent).toContain('November'));
    root!.render(h(MiniCalendar, { selected, onSelect: vi.fn() }));
    await new Promise((r) => setTimeout(r, 50));
    expect(host.textContent).toContain('November');
    // Today, with that day still the selected one.
    root!.render(h(MiniCalendar, { selected: new Date(2026, 9, 20), onSelect: vi.fn() }));
    await vi.waitFor(() => expect(host.textContent).toContain('October'));
  });
});
