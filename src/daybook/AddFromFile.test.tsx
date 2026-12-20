// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useIncoming } from './incoming';
import { AddFromFileHost } from './AddFromFile';

let root: Root | null = null;
const realImport = useData.getState().importObjects;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.checkVisibility = () => true;
});

beforeEach(() => {
  useSettings.setState({});
  useIncoming.setState({ ics: null, feed: null });
  useData.setState({ calendars: [], objects: {} });
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById('root')!);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useIncoming.setState({ ics: null, feed: null });
  useData.setState({ calendars: [], objects: {}, importObjects: realImport });
});

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:cold-start-1',
  'DTSTART:20261014T090000Z',
  'DTEND:20261014T100000Z',
  'SUMMARY:Dentist',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

describe('AddFromFile cold start', () => {
  it('enables Add and imports into the newly loaded calendar when calendars arrive after mount', async () => {
    const importObjects = vi.fn(async () => 1);
    useData.setState({ calendars: [], objects: {}, importObjects });
    useIncoming.setState({ ics: { text: ICS, name: 'invite.ics' } });
    await act(async () => root!.render(h(AddFromFileHost)));

    const addBtn = () => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Add')!;
    expect(addBtn().disabled).toBe(true);

    const cal: Calendar = { id: 'a|home', accountId: 'a', name: 'Home', color: '#2d772a', components: ['VEVENT'], readOnly: false, visible: true, order: 0 };
    await act(async () => useData.setState({ calendars: [cal] }));

    expect(addBtn().disabled).toBe(false);
    await act(async () => addBtn().click());
    expect(importObjects).toHaveBeenCalledWith('a|home', expect.arrayContaining([expect.objectContaining({ uid: 'cold-start-1' })]));
  });
});
