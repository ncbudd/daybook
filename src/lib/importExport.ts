// .ics import (split a calendar file into one object per UID) and export.
import ICAL from 'ical.js';
import { registerPlugin } from '@capacitor/core';
import { t } from '@/i18n';
import { errorMessage, useUi } from '@/store/ui';
import { isNative } from './platform';
import { addMissingTimezones } from './ical/events';
import { hash } from './backend/names';
import { HIDDEN_PROPERTY } from './hidden';
import { PERSISTENT_PROPERTY } from './persistent';
import { LEGACY_HIDDEN, LEGACY_PERSISTENT } from './ical/xprops';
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
 * file gets -2, the next -3, in the order of the file; `numbers` holds the
 * next one of each, so that thousands alike do not each count from 2 again.
 */
function uidFromContent(comp: ICAL.Component, taken: (uid: string) => boolean, numbers: Map<string, number>): string {
  const said = ['dtstart', 'due', 'summary', 'rrule', 'recurrence-id'].map((name) => comp.getFirstProperty(name)?.toICALString() ?? '');
  const base = `nouid-${hash([comp.name, ...said].join('|'))}`;
  let uid = `${base}@daybook.ncbudd.org`;
  let n = numbers.get(base) ?? 2;
  while (taken(uid)) uid = `${base}-${n++}@daybook.ncbudd.org`;
  numbers.set(base, n);
  return uid;
}

/** A VTIMEZONE longer than this is left out: the platform's own zones are a tenth of it, and every item gets a copy. */
const MAX_TIMEZONE = 64 * 1024;
/** What the items of one file may come to, their copies of its time zones included, in characters. */
const MAX_SPLIT = 64 * 1024 * 1024;

/** What only the user may ask for: a notification that stays, a title that is not shown. A file or feed from elsewhere must not. */
const OWN_CHOICES = [PERSISTENT_PROPERTY, LEGACY_PERSISTENT, HIDDEN_PROPERTY, LEGACY_HIDDEN];

/** Splits an .ics file into storable calendar objects. `foreign`: written by somebody else, so without `OWN_CHOICES`. */
export function splitIcsFile(text: string, { foreign = false } = {}): ImportItem[] {
  const roots = parseCalendars(text);
  // By TZID once, and each object pushed onto its group: a file of many objects sharing one UID stays linear.
  // The first definition of a zone counts, as in one calendar.
  const timezones = new Map(roots.flatMap((root) => root.getAllSubcomponents('vtimezone')).reverse().map((tz) => [String(tz.getFirstPropertyValue('tzid')), tz]));
  const groups = new Map<string, ICAL.Component[]>();
  const items = [...roots.flatMap((root) => root.getAllSubcomponents('vevent')), ...roots.flatMap((root) => root.getAllSubcomponents('vtodo'))];
  const written = new Set(items.map((c) => c.getFirstPropertyValue('uid')).filter(Boolean).map(String));
  const derived = new Set<string>();
  const numbers = new Map<string, number>();
  for (const comp of items) {
    if (foreign) for (const name of OWN_CHOICES) comp.removeAllProperties(name);
    let uid = comp.getFirstPropertyValue('uid') as string | null;
    if (!uid) {
      uid = uidFromContent(comp, (candidate) => written.has(candidate) || derived.has(candidate), numbers);
      derived.add(uid);
      comp.updatePropertyWithValue('uid', uid);
    }
    const group = groups.get(uid);
    if (group) group.push(comp);
    else groups.set(uid, [comp]);
  }
  const out: ImportItem[] = [];
  // Written once each; an oversized one is dropped, and the item then gets the platform's (addMissingTimezones).
  const zoneText = new Map<string, string | null>();
  const textOfZone = (id: string, tz: ICAL.Component) => {
    let known = zoneText.get(id);
    if (known === undefined) {
      const text = tz.toString();
      known = text.length > MAX_TIMEZONE ? null : text;
      zoneText.set(id, known);
    }
    return known;
  };
  let size = 0;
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
      const text = tz && textOfZone(id, tz);
      if (text) cal.addSubcomponent(ICAL.Component.fromString(text));
    }
    for (const c of comps) cal.addSubcomponent(ICAL.Component.fromString(c.toString()));
    addMissingTimezones(cal);
    const data = cal.toString() + '\r\n';
    // A small file can name one zone thousands of times over, and its items would fill the memory.
    size += data.length;
    if (size > MAX_SPLIT) throw new Error(t('data.feedTooLarge', { mib: MAX_SPLIT / 1024 / 1024 }));
    out.push({ uid, data, kind: comps[0].name === 'vtodo' ? 'task' : 'event' });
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
