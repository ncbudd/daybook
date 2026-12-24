// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventIcs, expandEvent } from '@/lib/ical/events';
import { parseObject } from '@/lib/ical/parse';
import type { EventData } from '@/lib/ical/types';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { saveEvent } from '@/lib/actions';
import { duplicateOps, duplicateTo, moveTargets, moveToCalendar, newFromTemplate, openMoveToCalendar, saveAsTemplate, useEventTools } from './eventActions';
import { currentTemplates } from './templates';

const cal = (id: string, readOnly = false): Calendar => ({ id, accountId: 'local', name: id === 'work' ? 'Work' : id, color: '#3366cc', components: ['VEVENT'], readOnly, visible: true, order: 0 });

const base = (over: Partial<EventData> = {}): EventData => ({
  uid: 'gym',
  title: 'Gym',
  description: '',
  location: 'Main St 5',
  start: new Date(2026, 2, 28, 18),
  end: new Date(2026, 2, 28, 19, 15),
  allDay: false,
  timezone: 'Europe/Berlin',
  alarms: [15],
  busy: true,
  attendees: [{ email: 'ola@example.com' }],
  organizer: { email: 'me@example.com' },
  categories: [],
  travel: 20,
  ...over,
});

const URL = 'local://home/gym.ics';
let applyOps: ReturnType<typeof vi.fn<(ops: unknown[]) => Promise<string[]>>>;
let moveObject: ReturnType<typeof vi.fn<(url: string, calendarId: string, data: string, uid: string) => Promise<void>>>;

function load(data: EventData, extra = '') {
  const ics = createEventIcs(data).replace('END:VEVENT', `${extra}END:VEVENT`);
  useData.setState({ calendars: [cal('home'), cal('work'), cal('feed', true)], objects: { home: { [URL]: { url: URL, etag: '"1"', calendarId: 'home', data: ics } } }, applyOps: applyOps as never, moveObject, revision: useData.getState().revision + 1 });
  const obj = parseObject({ url: URL, etag: '"1"', calendarId: 'home', data: ics })!;
  return { obj, occs: expandEvent(obj, new Date(2026, 0, 1), new Date(2027, 0, 1)) };
}

beforeEach(() => {
  useSettings.setState({ eventTemplates: undefined });
  useUi.setState({ toasts: [], popover: null, eventEditor: null });
  useEventTools.setState({ moveTarget: null, templatePicker: false });
  applyOps = vi.fn((_ops: unknown[]) => Promise.resolve(['local://home/copy.ics']));
  moveObject = vi.fn((_url: string, _calendarId: string, _data: string, _uid: string) => Promise.resolve());
});

afterEach(() => useData.setState({ calendars: [], objects: {} }));

describe('duplicate to a later day', () => {
  it('copies a single event as written, without its guests, at the same time on the clock (over a change of the clocks)', () => {
    const { obj, occs } = load(base(), 'X-OTHER-APP:keep me\r\n');
    const copy = duplicateOps(obj, occs[0], 1, 'home');
    const out = parseObject({ url: 'x', etag: '', calendarId: 'home', data: copy.data })!;
    const [occ] = expandEvent(out, new Date(2026, 0, 1), new Date(2027, 0, 1));
    expect(occ.start).toEqual(new Date(2026, 2, 29, 18));
    expect(occ.end).toEqual(new Date(2026, 2, 29, 19, 15));
    expect(occ.uid).not.toBe('gym');
    expect(occ.travel).toBe(20);
    expect(copy.data).toMatch(/X-OTHER-APP:keep me/);
    expect(copy.data).not.toMatch(/ATTENDEE|ORGANIZER/);
  });

  it('makes an instance of a series an event of its own, and saves it with Undo', async () => {
    const { occs } = load(base({ rrule: { freq: 'DAILY', interval: 1, count: 5 } }));
    await duplicateTo(occs[2], 7);
    const ops = applyOps.mock.calls[0][0] as { type: string; calendarId: string; data: string }[];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: 'create', calendarId: 'home' });
    expect(ops[0].data.slice(ops[0].data.indexOf('BEGIN:VEVENT'))).not.toMatch(/RRULE/);
    const [occ] = expandEvent(parseObject({ url: 'x', etag: '', calendarId: 'home', data: ops[0].data })!, new Date(2026, 0, 1), new Date(2027, 0, 1));
    expect(occ.start).toEqual(new Date(2026, 3, 6, 18));
    expect(useUi.getState().toasts.at(-1)?.action).toBeTruthy();
  });
});

describe('move to calendar', () => {
  it('offers the other calendars that can be written to', () => {
    const { occs } = load(base());
    expect(moveTargets(occs[0]).map((c) => c.id)).toEqual(['work']);
    openMoveToCalendar(occs[0]);
    expect(useEventTools.getState().moveTarget).toBe(occs[0]);
  });

  it('moves the whole event and offers Undo, which moves it back', async () => {
    const { obj, occs } = load(base());
    expect(await moveToCalendar(occs[0], 'work')).toBe(true);
    expect(moveObject).toHaveBeenCalledWith(URL, 'work', obj.data, 'gym');
    const toast = useUi.getState().toasts.at(-1)!;
    expect(toast.message).toBe('Moved to Work');
    // The copy now in Work, as the store has it after the move.
    useData.setState({ objects: { work: { 'local://work/gym.ics': { url: 'local://work/gym.ics', etag: '"2"', calendarId: 'work', data: obj.data } } } });
    toast.action!.run();
    expect(moveObject).toHaveBeenLastCalledWith('local://work/gym.ics', 'home', obj.data, 'gym');
  });

  it('whose copy was changed since, stays as it is', async () => {
    const { obj, occs } = load(base());
    await moveToCalendar(occs[0], 'work');
    useData.setState({ objects: { work: { 'local://work/gym.ics': { url: 'local://work/gym.ics', etag: '"3"', calendarId: 'work', data: obj.data.replace(/SUMMARY:.*/, 'SUMMARY:Pool') } } } });
    moveObject.mockClear();
    useUi.getState().toasts.at(-1)!.action!.run();
    expect(moveObject).not.toHaveBeenCalled();
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ kind: 'error', message: 'It was changed again since, so it was left as it is.' });
  });

  it('chosen in the form, takes every date along with the changes, and Undo brings the event back as it was', async () => {
    const { obj, occs } = load(base({ rrule: { freq: 'DAILY', interval: 1, count: 5 } }));
    const data = { ...base({ rrule: { freq: 'DAILY', interval: 1, count: 5 } }), title: 'Pool' };
    expect(await saveEvent({ mode: 'edit', data, calendarId: 'home', occurrence: occs[0] }, data, 'work', () => {})).toBe(true);
    const moved = moveObject.mock.calls[0][2];
    expect(moved).toMatch(/SUMMARY:Pool/);
    useData.setState({ objects: { work: { 'local://work/gym.ics': { url: 'local://work/gym.ics', etag: '"2"', calendarId: 'work', data: moved } } } });
    useUi.getState().toasts.at(-1)!.action!.run();
    expect(moveObject).toHaveBeenLastCalledWith('local://work/gym.ics', 'home', obj.data, 'gym');
  });

  it('says so when there is nowhere to move it, or the move failed', async () => {
    const { occs } = load(base());
    useData.setState({ calendars: [cal('home')] });
    openMoveToCalendar(occs[0]);
    expect(useEventTools.getState().moveTarget).toBeNull();
    expect(useUi.getState().toasts.at(-1)?.message).toBe('There is no other calendar to move it to');
    useData.setState({ calendars: [cal('home'), cal('work')] });
    moveObject.mockImplementationOnce(() => Promise.reject(new Error('Server down')));
    expect(await moveToCalendar(occs[0], 'work')).toBe(false);
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ kind: 'error', message: 'Server down' });
  });
});

describe('save as template and new from it', () => {
  it('keeps the event as a template, and opens the editor with it on the day in view', () => {
    const { occs } = load(base({ rrule: { freq: 'WEEKLY', interval: 1, byDay: ['SA'] } }));
    const tpl = saveAsTemplate(occs[0])!;
    expect(currentTemplates()).toEqual([tpl]);
    expect(useUi.getState().toasts.at(-1)?.message).toBe('Saved as template “Gym”');
    // A second one is told apart.
    expect(saveAsTemplate(occs[0])!.name).toBe('Gym (2)');
    useUi.setState({ view: 'week', date: new Date(2026, 10, 10) });
    newFromTemplate(tpl);
    const editor = useUi.getState().eventEditor!;
    expect(editor).toMatchObject({ mode: 'create', calendarId: 'home' });
    expect(editor.data).toMatchObject({ title: 'Gym', location: 'Main St 5', travel: 20, start: new Date(2026, 10, 14, 18), rrule: { freq: 'WEEKLY', byDay: ['SA'] } });
  });
});
