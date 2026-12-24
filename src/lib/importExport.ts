// .ics import (split a calendar file into one object per UID) and export.
import ICAL from 'ical.js';
import { registerPlugin } from '@capacitor/core';
import { t } from '@/i18n';
import { errorMessage, useUi } from '@/store/ui';
import { isNative } from './platform';
import { addMissingTimezones } from './ical/events';
import { hash } from './backend/names';
import { parseCalendars, parseIcs, wrapCalendar, type RawObject } from './ical/parse';

export interface ImportItem {
  uid: string;
  data: string;
  kind: 'event' | 'task';
}

/**
 * A UID for an item written without one, from what it says: the same item
 * gets the same UID each time the file is read (a feed refreshed every 15
 * minutes, the same file imported twice), so it keeps its address, its
 * reminders and what is shown of it. A second item that says the same in one
 * file gets -2, the next -3, in the order of the file.
 */
function uidFromContent(comp: ICAL.Component, taken: (uid: string) => boolean): string {
  const said = ['dtstart', 'due', 'summary', 'rrule', 'recurrence-id'].map((name) => comp.getFirstProperty(name)?.toICALString() ?? '');
  const base = `nouid-${hash([comp.name, ...said].join('|'))}`;
  let uid = `${base}@daybook.ncbudd.org`;
  for (let n = 2; taken(uid); n++) uid = `${base}-${n}@daybook.ncbudd.org`;
  return uid;
}

/** Splits an .ics file into storable calendar objects. */
export function splitIcsFile(text: string): ImportItem[] {
  const roots = parseCalendars(text);
  // By TZID once, and each object pushed onto its group: a file of many objects sharing one UID stays linear.
  // The first definition of a zone counts, as in one calendar.
  const timezones = new Map(roots.flatMap((root) => root.getAllSubcomponents('vtimezone')).reverse().map((tz) => [String(tz.getFirstPropertyValue('tzid')), tz]));
  const groups = new Map<string, ICAL.Component[]>();
  const items = [...roots.flatMap((root) => root.getAllSubcomponents('vevent')), ...roots.flatMap((root) => root.getAllSubcomponents('vtodo'))];
  const written = new Set(items.map((c) => c.getFirstPropertyValue('uid')).filter(Boolean).map(String));
  const derived = new Set<string>();
  for (const comp of items) {
    let uid = comp.getFirstPropertyValue('uid') as string | null;
    if (!uid) {
      uid = uidFromContent(comp, (candidate) => written.has(candidate) || derived.has(candidate));
      derived.add(uid);
      comp.updatePropertyWithValue('uid', uid);
    }
    const group = groups.get(uid);
    if (group) group.push(comp);
    else groups.set(uid, [comp]);
  }
  const out: ImportItem[] = [];
  for (const [uid, comps] of groups) {
    const usedTz = new Set<string>();
    for (const c of comps) {
      for (const p of c.getAllProperties()) {
        const tz = p.getParameter('tzid');
        if (typeof tz === 'string') usedTz.add(tz);
      }
    }
    const cal = wrapCalendar();
    for (const id of usedTz) {
      const tz = timezones.get(id);
      if (tz) cal.addSubcomponent(ICAL.Component.fromString(tz.toString()));
    }
    for (const c of comps) cal.addSubcomponent(ICAL.Component.fromString(c.toString()));
    addMissingTimezones(cal);
    out.push({ uid, data: cal.toString() + '\r\n', kind: comps[0].name === 'vtodo' ? 'task' : 'event' });
  }
  return out;
}

/** Merges all objects of a calendar into a single .ics document. */
export function mergeObjects(objects: RawObject[], name?: string): string {
  const cal = wrapCalendar();
  if (name) cal.updatePropertyWithValue('x-wr-calname', name);
  const seenTz = new Set<string>();
  for (const raw of objects) {
    try {
      const root = parseIcs(raw.data);
      for (const tz of [...root.getAllSubcomponents('vtimezone')]) {
        const id = String(tz.getFirstPropertyValue('tzid'));
        if (seenTz.has(id)) continue;
        seenTz.add(id);
        cal.addSubcomponent(tz);
      }
      for (const c of [...root.getAllSubcomponents()]) {
        if (c.name !== 'vtimezone') cal.addSubcomponent(c);
      }
    } catch {
      /* skip unparsable objects */
    }
  }
  return cal.toString() + '\r\n';
}

interface SaveFilePlugin {
  /** The system's "save as" screen; `saved` is false when it was left without saving. */
  save(options: { name: string; text: string; type: string }): Promise<{ saved: boolean }>;
}
const SaveFile = registerPlugin<SaveFilePlugin>('SaveFile');

/**
 * Saves a file: a download in a browser. In the Android app a download link
 * does nothing at all, so there the system asks where to put it.
 */
export function downloadText(filename: string, text: string, type = 'text/calendar') {
  if (isNative) {
    void SaveFile.save({ name: filename, text, type }).then(
      ({ saved }) => saved && useUi.getState().toast(t('toast.fileSaved', { name: filename }), 'success'),
      (err: unknown) => useUi.getState().toast(errorMessage(err), 'error'),
    );
    return;
  }
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
