// Daybook: what an event's More menu offers beyond upstream's (ENH-7, ENH-13):
// "Move to calendar…", "Duplicate to tomorrow / next week" and "Save as
// template", and the dialogs they and "New from template…" open. Every
// write goes through the app's own paths: applyWithUndo (outbox, Undo) and
// moveObject, the way the editor moves an event to another calendar.
import { addDays } from 'date-fns';
import { create } from 'zustand';
import { t } from '@/i18n';
import { getParsedObject } from '@/hooks/useCalendarData';
import { applyWithUndo, defaultEventCalendarId } from '@/lib/actions';
import { createEventIcs, duplicateEventIcs, eventDataFor, updateEvent } from '@/lib/ical/events';
import { parseIcs, parseObject, type ParsedObject } from '@/lib/ical/parse';
import type { EventData, Occurrence } from '@/lib/ical/types';
import { calendarsFor, useData } from '@/store/data';
import { errorMessage, useUi } from '@/store/ui';
import { currentTemplates, eventFromTemplate, MAX_TEMPLATES, saveTemplates, templateFrom, type EventTemplate } from './templates';

/** The dialogs of the event tools, outside the ui store (EventToolDialogs.tsx draws them). */
export const useEventTools = create<{ moveTarget: Occurrence | null; templatePicker: boolean }>(() => ({ moveTarget: null, templatePicker: false }));

const toast = (...args: Parameters<ReturnType<typeof useUi.getState>['toast']>) => useUi.getState().toast(...args);

/** The calendars an event can be moved to: those it can be written in, but its own. */
export function moveTargets(occ: Pick<Occurrence, 'calendarId'>) {
  return calendarsFor('VEVENT', useData.getState().calendars).filter((c) => !c.readOnly && c.id !== occ.calendarId);
}

export function openMoveToCalendar(occ: Occurrence): void {
  if (!moveTargets(occ).length) {
    toast(t('event.noOtherCalendar'), 'info');
    return;
  }
  useUi.getState().openPopover(null);
  useEventTools.setState({ moveTarget: occ });
}

/** The copy of an object that lands in another calendar when it moves: what it says, as it is. */
function findMoved(calendarId: string, uid: string): { url: string; data: string } | undefined {
  const map = useData.getState().objects[calendarId] ?? {};
  return Object.values(map).find((raw) => parseObject(raw)?.uid === uid);
}

/**
 * Moves the whole event (every instance of a series, as the editor does when
 * its calendar changes) to `calendarId`, with an Undo that moves it back.
 */
export async function moveToCalendar(occ: Occurrence, calendarId: string): Promise<boolean> {
  const obj = getParsedObject(occ.objectUrl);
  const from = occ.calendarId;
  const target = useData.getState().calendars.find((c) => c.id === calendarId);
  if (!obj || !target) {
    toast(t('data.itemMissing'), 'error');
    return false;
  }
  try {
    await useData.getState().moveObject(obj.url, calendarId, obj.data, obj.uid);
    toast(t('event.movedTo', { calendar: target.name }), 'success', {
      label: t('toast.undo'),
      run: () => {
        const moved = findMoved(calendarId, obj.uid);
        if (moved) void useData.getState().moveObject(moved.url, from, moved.data, obj.uid).catch((err) => toast(errorMessage(err), 'error'));
      },
    });
    return true;
  } catch (err) {
    toast(errorMessage(err), 'error');
    return false;
  }
}

/**
 * The copy of `occ` `days` later, as a new event of its own: a single event
 * is copied as written (what the app does not show stays) without its
 * guests, as Duplicate does; an instance of a series becomes a single event
 * of its own. Days count on the calendar: the copy is at the same time on
 * the clock across a change of the clocks.
 */
export function duplicateOps(obj: ParsedObject, occ: Occurrence, days: number, calendarId: string): { uid: string; data: string } {
  const data = eventDataFor(obj, occ);
  const start = addDays(occ.start, days);
  const end = addDays(occ.end, days);
  const copy = duplicateEventIcs(obj, false);
  const moved: EventData = { ...data, uid: copy.uid, start, end, attendees: [], organizer: undefined };
  if (occ.isRecurring) return { uid: copy.uid, data: createEventIcs({ ...moved, rrule: undefined, ruleAsWritten: undefined }) };
  // The verbatim copy, moved: as an edit of it, which keeps every property it has.
  const parsed: ParsedObject = { url: 'copy', etag: '', calendarId, data: copy.data, root: parseIcs(copy.data), kind: 'event', uid: copy.uid };
  const [op] = updateEvent(parsed, { start: occ.start }, moved, 'all');
  return { uid: copy.uid, data: (op as { data: string }).data };
}

export async function duplicateTo(occ: Occurrence, days: number): Promise<void> {
  const obj = getParsedObject(occ.objectUrl);
  if (!obj) return;
  const cal = useData.getState().calendars.find((c) => c.id === occ.calendarId);
  const target = cal && !cal.readOnly ? cal.id : defaultEventCalendarId();
  if (!target) return;
  useUi.getState().openPopover(null);
  try {
    const copy = duplicateOps(obj, occ, days, target);
    await applyWithUndo([{ type: 'create', calendarId: target, uid: copy.uid, data: copy.data }], t('toast.eventCreated'));
  } catch (err) {
    toast(errorMessage(err), 'error');
  }
}

/** Keeps the event, without its dates, as a template (src/daybook/templates.ts). */
export function saveAsTemplate(occ: Occurrence): EventTemplate | undefined {
  const obj = getParsedObject(occ.objectUrl);
  if (!obj) return undefined;
  const list = currentTemplates();
  if (list.length >= MAX_TEMPLATES) {
    toast(t('template.full', { n: MAX_TEMPLATES }), 'error');
    return undefined;
  }
  const tpl = templateFrom(eventDataFor(obj, occ), occ.calendarId, list.map((x) => x.name));
  saveTemplates([...list, tpl]);
  toast(t('template.saved', { name: tpl.name }), 'success', { label: t('template.rename'), run: () => useUi.getState().openSettings('general') });
  return tpl;
}

export function openTemplatePicker(): void {
  useUi.getState().setSidebarOpen(false);
  useEventTools.setState({ templatePicker: true });
}

/** The day a new event goes on: the one in view in the time grids, else today (as startNewEvent). */
export function dayForNew(): Date {
  const ui = useUi.getState();
  return ui.view === 'day' || ui.view === 'days' || ui.view === 'week' ? ui.date : new Date();
}

/** Opens the editor with a new event from the template, on the day in view. */
export function newFromTemplate(tpl: EventTemplate, day = dayForNew()): void {
  useEventTools.setState({ templatePicker: false });
  const { data, calendarId } = eventFromTemplate(tpl, day);
  if (!calendarId) {
    toast(t('editor.noCalendar'), 'error');
    return;
  }
  useUi.getState().openEventEditor({ mode: 'create', calendarId, data });
}
