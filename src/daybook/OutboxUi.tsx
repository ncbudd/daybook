// Daybook: what the user sees of the changes waiting to sync (store/outbox.ts).
//
// - OutboxNotice, over the calendar: "3 changes saved on this device" while
//   they wait; "1 change needs your choice" / "1 change couldn't be saved"
//   with Review when the user has to decide.
// - OutboxDialog: each change in conflict or refused, side by side with the
//   server's version, and what can be done about it.
// - OutboxMark: the line in an item's popover saying its change waits.
// - useQueuedNotice: once per spell without a connection, a toast that the
//   change was kept, not lost.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AlertTriangle, CloudOff, CloudUpload, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useData } from '@/store/data';
import { contactsAccount } from '@/daybook/contacts';
import { parseIcs } from '@/lib/ical/parse';
import { itemDifferences } from '@/daybook/itemDifferences';
import { onQueued, outboxCounts, useOutbox, type OutboxEntry } from '@/store/outbox';
import { useUi } from '@/store/ui';
import { useFormat, type Formatter } from '@/hooks/useFormat';

/** With a connection and no failed send, a waiting change is said only once it has waited clearly longer than a normal send. */
const SLOW_MS = 15000;

/**
 * Whether the banner says changes wait: with no connection, once a send found the server out of reach,
 * or when one has waited clearly longer than a normal send. A change merely on its way raises nothing.
 */
export function pendingBannerShown(entries: readonly OutboxEntry[], offline: boolean, now: number): boolean {
  const pending = entries.filter((e) => e.state === 'pending');
  if (!pending.length) return false;
  return offline || pending.some((e) => e.stalled || now - e.at >= SLOW_MS);
}

/** A short summary of an item's text: its title and when it is. */
export function describeItem(data: string | undefined, fmt?: Formatter): { title: string; when: string; where: string } {
  /** The app's own date and time formats (Settings: 12/24 h, language) when given; else the browser's. */
  const show = (date: Date, withTime: boolean) =>
    fmt ? (withTime ? `${fmt.date(date, { day: 'numeric', month: 'short', year: 'numeric' })}, ${fmt.time(date)}` : fmt.date(date, { day: 'numeric', month: 'short', year: 'numeric' })) : date.toLocaleString(undefined, withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });
  if (!data) return { title: '(deleted)', when: '', where: '' };
  // Only the event or task itself: a VTIMEZONE before it has DTSTARTs of its own (1970...).
  const all = data.replace(/\r?\n[ \t]/g, '');
  const unfolded = /BEGIN:(VEVENT|VTODO)[\s\S]*?END:\1/.exec(all)?.[0] ?? all;
  const prop = (name: string) => {
    const m = new RegExp(`^${name}(?:;[^:\\r\\n]*)?:(.*)$`, 'm').exec(unfolded);
    return m ? m[1].trim().replace(/\\([,;\\])/g, '$1').replace(/\\n/gi, ' ') : '';
  };
  const stamp = prop('DTSTART') || prop('DUE');
  let when = '';
  // The time in this device's zone: read by the iCalendar parser, which knows UTC
  // ("…Z") and the TZID zones; the plain reading is what is left if it cannot.
  try {
    const comp = parseIcs(data).getFirstSubcomponent('vevent') ?? parseIcs(data).getFirstSubcomponent('vtodo');
    const value = (comp?.getFirstPropertyValue('dtstart') ?? comp?.getFirstPropertyValue('due')) as { isDate?: boolean; toJSDate?: () => Date } | null;
    if (value?.toJSDate) {
      const date = value.toJSDate();
      when = show(date, !value.isDate);
    }
  } catch {
    // Falls through to the plain reading.
  }
  const m = when ? null : /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/.exec(stamp);
  if (m) {
    const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
    when = show(date, !!m[4]);
  }
  return { title: prop('SUMMARY') || '(untitled)', when, where: prop('LOCATION') };
}

/** "Fastmail" when every one of the accounts (by id) is the Fastmail one, else "the server". */
export function serverNameFor(accountIds: readonly (string | undefined)[], accounts = useData.getState().accounts): string {
  const ids = accountIds.filter((id): id is string => !!id);
  if (!ids.length) return 'the server';
  return ids.every((id) => {
    const a = accounts.find((x) => x.id === id);
    return !!a && contactsAccount([a]) !== undefined;
  })
    ? 'Fastmail'
    : 'the server';
}

/** The sentence under a waiting change: why it waits, and what it waits for. */
export function pendingNoticeText(count: number, syncing: boolean, offline: boolean, server: string): string {
  return `${plural(count, 'change', 'changes')} saved on this device. ${syncing && !offline ? 'Syncing…' : `${count === 1 ? 'It’ll' : 'They’ll'} sync when ${offline ? 'you’re back online' : `Daybook can reach ${server}`}.`}`;
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

export function OutboxNotice({ className = '' }: { className?: string }) {
  const entries = useOutbox((s) => s.entries);
  const syncing = useData((s) => Object.values(s.syncing).some(Boolean));
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const counts = useMemo(() => outboxCounts(entries), [entries]);
  // Follows the connection as it comes and goes.
  const offline = useSyncExternalStore(
    (onChange) => {
      window.addEventListener('online', onChange);
      window.addEventListener('offline', onChange);
      return () => {
        window.removeEventListener('online', onChange);
        window.removeEventListener('offline', onChange);
      };
    },
    () => navigator.onLine === false,
    () => false,
  );
  const oldestPending = useMemo(() => Math.min(...entries.filter((e) => e.state === 'pending').map((e) => e.at)), [entries]);

  // Wakes up once the oldest waiting change has waited longer than a normal send.
  useEffect(() => {
    if (!counts.pending) return;
    const wait = oldestPending + SLOW_MS - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), wait + 50);
    return () => clearTimeout(timer);
  }, [counts.pending, oldestPending]);

  const showPending = pendingBannerShown(entries, offline, Math.max(now, Date.now()));
  const needsChoice = counts.conflict + counts.failed;
  if (!showPending && !needsChoice) return open ? <OutboxDialog onClose={() => setOpen(false)} /> : null;

  const parts: string[] = [];
  if (counts.conflict) parts.push(`${plural(counts.conflict, 'change needs', 'changes need')} your choice`);
  if (counts.failed) parts.push(`${plural(counts.failed, 'change', 'changes')} couldn't be saved`);
  const text = needsChoice
    ? parts.join(' · ')
    : pendingNoticeText(counts.pending, syncing, offline, serverNameFor(entries.filter((e) => e.state === 'pending').map((e) => e.accountId)));
  const Icon = needsChoice ? AlertTriangle : offline ? CloudOff : CloudUpload;

  return (
    <>
      <div
        role="status"
        data-outbox-notice
        className={`bg-bg text-text border-border-weak mb-2 flex items-center gap-x-2 rounded-xl border py-1 pr-1 pl-3 text-[0.8125rem] ${needsChoice ? '' : 'min-h-10'} ${className}`}
      >
        <Icon size={16} className={`shrink-0 ${needsChoice ? 'text-warning' : 'text-text-weak'}`} aria-hidden />
        <span className="line-clamp-2 min-w-0 flex-1 leading-snug">{text}</span>
        {needsChoice > 0 && (
          <Button size="sm" variant="primary" onClick={() => setOpen(true)}>
            Review
          </Button>
        )}
      </div>
      {open && <OutboxDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function VersionCard({ label, data }: { label: string; data: string | undefined }) {
  const fmt = useFormat();
  const item = describeItem(data, fmt);
  return (
    <div className="border-border-weak min-w-0 flex-1 rounded-lg border p-3">
      <p className="text-text-weak mb-1 text-xs font-semibold tracking-wide uppercase">{label}</p>
      {data === undefined ? (
        <p className="text-[0.8125rem] italic">Deleted</p>
      ) : (
        <>
          <p className="font-semibold break-words">{item.title}</p>
          {item.when && <p className="text-text-weak text-[0.8125rem]">{item.when}</p>}
          {item.where && <p className="text-text-weak text-[0.8125rem] break-words">{item.where}</p>}
        </>
      )}
    </div>
  );
}

/** What happened to an item both here and elsewhere; `movedTo`: the calendar it was moved to here. */
export function conflictText({ mine, theirs, movedTo }: { mine?: string; theirs?: string; movedTo?: string }): string {
  if (movedTo !== undefined && theirs !== undefined) return `You moved this to ${movedTo} while offline, but it was changed on another device. If you keep this device’s, that change is lost.`;
  if (theirs === undefined) return 'You changed this while offline, but it was deleted on another device.';
  if (mine === undefined) return 'You deleted this while offline, but it was changed on another device.';
  return 'You changed this while offline, and it was also changed on another device.';
}

function EntryRow({ entry, server }: { entry: OutboxEntry; server: string }) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = (action: () => Promise<void>) => async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      useUi.getState().toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const store = useData.getState();
  const { moved } = entry;
  const copy = useData((s) => (moved ? s.objects[moved.calendarId]?.[moved.url]?.data : undefined));
  const target = useData((s) => (moved ? s.calendars.find((c) => c.id === moved.calendarId)?.name : undefined));
  const mine = moved ? copy : entry.kind === 'delete' ? undefined : entry.data;
  const theirs = entry.server === null ? undefined : entry.server?.data;

  if (entry.state === 'failed') {
    return (
      <li className="flex flex-col gap-3 py-4">
        <div className="flex flex-wrap gap-3">
          <VersionCard label="Your change" data={mine} />
        </div>
        <p className="text-danger text-[0.8125rem]">The server refused it: {entry.error ?? 'no reason given'}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="primary" loading={busy} icon={<RefreshCw size={14} />} onClick={run(() => store.retryChange(entry.id))}>
            Try again
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={run(() => store.discardChange(entry.id))}>
            Discard my change
          </Button>
        </div>
      </li>
    );
  }

  // A moved item is not kept twice.
  const both = mine !== undefined && theirs !== undefined && !moved;
  const differ = mine !== undefined && theirs !== undefined ? itemDifferences(mine, theirs) : [];
  return (
    <li className="flex flex-col gap-3 py-4">
      <p className="text-[0.8125rem]">
        {conflictText({ mine, theirs, movedTo: copy === undefined ? undefined : target })}
      </p>
      <div className="flex flex-col gap-3 sm:flex-row">
        <VersionCard label="This device" data={mine} />
        <VersionCard label={`${server === 'the server' ? 'Server' : server} (changed elsewhere)`} data={theirs} />
      </div>
      {differ.length > 0 && <p className="text-text-weak text-[0.8125rem]">Also different: {differ.join(', ')}.</p>}
      {/* The safe choice first; the one that overwrites what changed elsewhere last. */}
      <div className="flex flex-wrap gap-2">
        {both && (
          <Button size="sm" variant="outline" disabled={busy} onClick={run(() => store.resolveConflict(entry.id, 'both'))}>
            Keep both
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={run(() => store.resolveConflict(entry.id, 'theirs'))}>
          {server === 'the server' ? 'Keep the server’s' : `Keep ${server}’s`}
        </Button>
        <Button size="sm" variant="primary" loading={busy} onClick={run(() => store.resolveConflict(entry.id, 'mine'))}>
          Keep this device’s
        </Button>
      </div>
    </li>
  );
}

export function OutboxDialog({ onClose }: { onClose: () => void }) {
  // Filtered outside the selector: a new array from it on every call would loop.
  const all = useOutbox((s) => s.entries);
  const entries = useMemo(() => all.filter((e) => e.state !== 'pending'), [all]);
  useEffect(() => {
    if (!entries.length) onClose();
  }, [entries.length, onClose]);
  // The one just decided took the focus with it: on to the next one.
  const list = useRef<HTMLUListElement>(null);
  const shown = useRef(entries.length);
  useEffect(() => {
    if (entries.length < shown.current && document.activeElement === document.body) list.current?.querySelector('button')?.focus();
    shown.current = entries.length;
  }, [entries.length]);
  return (
    <Modal open onClose={onClose} title="Changes that need you" size="md">
      <p className="text-text-weak text-[0.8125rem]">Nothing is lost while these wait. Daybook keeps your version on this device until you choose.</p>
      <ul ref={list} className="divide-border-weak divide-y">
        {entries.map((e) => (
          <EntryRow key={e.id} entry={e} server={serverNameFor([e.accountId])} />
        ))}
      </ul>
    </Modal>
  );
}

/** One line in an item's popover when a change of it waits. */
export function OutboxMark({ url }: { url: string }) {
  const entry = useOutbox((s) => s.entries.find((e) => e.url === url));
  if (!entry) return null;
  const text =
    entry.state === 'conflict' ? 'Changed elsewhere too: needs your choice' : entry.state === 'failed' ? 'Couldn’t be saved on the server' : 'Saved on this device, waiting to sync';
  const Icon = entry.state === 'pending' ? CloudUpload : AlertTriangle;
  return (
    <span data-outbox-mark className={`inline-flex items-center gap-1 text-xs font-semibold ${entry.state === 'pending' ? 'text-text-weak' : 'text-warning'}`}>
      <Icon size={13} aria-hidden />
      {text}
    </span>
  );
}

/** Once per spell without a connection: says the change is kept, not lost. */
export function useQueuedNotice(): void {
  useEffect(() => {
    let told = false;
    const reset = () => {
      told = false;
    };
    window.addEventListener('online', reset);
    const stop = onQueued((entry, stored) => {
      if (!stored) {
        useUi.getState().toast('This change couldn’t be saved on this device. Keep Daybook open until it has synced.', 'error');
        return;
      }
      if (told) return;
      told = true;
      useUi.getState().toast(`Saved on this device. It’ll sync when Daybook can reach ${serverNameFor([entry.accountId])}.`, 'info');
    });
    return () => {
      stop();
      window.removeEventListener('online', reset);
    };
  }, []);
}
