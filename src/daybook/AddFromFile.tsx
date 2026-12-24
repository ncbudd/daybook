// Daybook: "Add to calendar" for an .ics file opened with Daybook: what is
// in it (title, time, place), the calendar to put it in, and Add. Events go
// to a calendar, tasks to a task list. An item already in one of your
// calendars (the same UID: an invitation accepted in Fastmail, a file opened
// twice) is said so and left out.
//
// Opening an invitation here adds it without answering the organizer: that
// is done by accepting it in Fastmail, which then puts it in the calendar.
import { useMemo, useRef, useState } from 'react';
import { CalendarPlus, Check, Copy, ExternalLink, ListTodo, MapPin } from 'lucide-react';
import { isNative } from '@/lib/platform';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { splitIcsFile, type ImportItem } from '@/lib/importExport';
import { uidOf, useData } from '@/store/data';
import { useUi, errorMessage } from '@/store/ui';
import { describeItem } from './OutboxUi';
import { useFormat } from '@/hooks/useFormat';
import { closeIncomingFile, subscribeHere, useIncoming } from './incoming';

export function AddFromFileHost() {
  const ics = useIncoming((s) => s.ics);
  const feed = useIncoming((s) => s.feed);
  if (feed) return <SubscribeChoice url={feed} />;
  if (!ics) return null;
  return <AddFromFile text={ics.text} name={ics.name} />;
}

/**
 * A webcal link: subscribing in Fastmail puts the calendar on every device
 * (Fastmail fetches it; Daybook shows it as one of your calendars); a
 * subscription in the app stays on this device. The browser has only the
 * first: the Daybook server talks to Fastmail and nothing else.
 */
function SubscribeChoice({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  const close = () => useIncoming.setState({ feed: null });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Modal
      open
      onClose={close}
      size="md"
      title="Subscribe to a calendar"
      footer={
        <div className="flex w-full flex-wrap justify-end gap-2">
          {isNative && <Button onClick={() => subscribeHere(url)}>Only on this phone</Button>}
          <Button variant="primary" icon={<ExternalLink size={16} />} onClick={() => void copy().then(() => window.open(FASTMAIL_CALENDAR_SETTINGS, '_blank', 'noopener'))}>
            Subscribe in Fastmail
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3 text-[0.875rem]">
        <p className="bg-bg-weak rounded-xl p-3 break-all">{url}</p>
        <p>
          Subscribing in Fastmail puts this calendar on all your devices, and it shows up in Daybook with your other calendars. The address is copied: in Fastmail, choose <b>Add calendar → Subscribe</b> and paste it.
        </p>
        <Button size="sm" icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy address'}
        </Button>
      </div>
    </Modal>
  );
}

const FASTMAIL_CALENDAR_SETTINGS = 'https://app.fastmail.com/settings/calendars';

/** UIDs already stored in any calendar. */
function storedUids(): Set<string> {
  const out = new Set<string>();
  for (const map of Object.values(useData.getState().objects)) {
    // uidOf unfolds the lines first: an Outlook UID is longer than one line.
    for (const raw of Object.values(map)) {
      const uid = uidOf(raw);
      if (uid) out.add(uid);
    }
  }
  return out;
}

function AddFromFile({ text, name }: { text: string; name?: string }) {
  const fmt = useFormat();
  const calendars = useData((s) => s.calendars);
  const parsed = useMemo(() => {
    try {
      return { items: splitIcsFile(text, { foreign: true }), invite: /^METHOD:REQUEST/im.test(text), error: '' };
    } catch (err) {
      return { items: [] as ImportItem[], invite: false, error: errorMessage(err) };
    }
  }, [text]);
  const known = useMemo(storedUids, []);
  const fresh = parsed.items.filter((i) => !known.has(i.uid));
  const events = fresh.filter((i) => i.kind === 'event');
  const tasks = fresh.filter((i) => i.kind === 'task');
  const eventCals = calendars.filter((c) => !c.readOnly && c.components.includes('VEVENT'));
  const taskLists = calendars.filter((c) => !c.readOnly && c.components.includes('VTODO'));
  const [eventCal, setEventCal] = useState(() => (eventCals.find((c) => c.visible) ?? eventCals[0])?.id ?? '');
  const [taskList, setTaskList] = useState(() => (taskLists.find((c) => c.visible) ?? taskLists[0])?.id ?? '');
  const effectiveEventCal = eventCals.some((c) => c.id === eventCal) ? eventCal : ((eventCals.find((c) => c.visible) ?? eventCals[0])?.id ?? '');
  const effectiveTaskList = taskLists.some((c) => c.id === taskList) ? taskList : ((taskLists.find((c) => c.visible) ?? taskLists[0])?.id ?? '');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const add = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      let n = 0;
      if (events.length && effectiveEventCal) n += await useData.getState().importObjects(effectiveEventCal, events);
      if (tasks.length && effectiveTaskList) n += await useData.getState().importObjects(effectiveTaskList, tasks);
      useUi.getState().toast(n === 1 ? 'Added to your calendar' : `Added ${n} items`, 'success');
      closeIncomingFile();
    } catch (err) {
      useUi.getState().toast(errorMessage(err), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const shown = parsed.items.slice(0, 20);
  return (
    <Modal
      open
      onClose={closeIncomingFile}
      size="md"
      title={parsed.items.length === 1 ? 'Add to calendar' : `Add ${parsed.items.length} items to calendar`}
      footer={
        <div className="flex w-full flex-wrap justify-end gap-2">
          <Button onClick={closeIncomingFile}>Cancel</Button>
          <Button variant="primary" icon={<CalendarPlus size={16} />} loading={busy} disabled={!fresh.length || (events.length > 0 && !effectiveEventCal) || (tasks.length > 0 && !effectiveTaskList)} onClick={() => void add()}>
            {fresh.length ? 'Add' : 'Nothing to add'}
          </Button>
        </div>
      }
    >
      {parsed.error ? (
        <p className="text-danger text-[0.875rem]">This file could not be read: {parsed.error}</p>
      ) : (
        <div className="flex flex-col gap-3 text-[0.875rem]">
          {name && <p className="text-text-weak text-[0.8125rem] break-all">{name}</p>}
          <ul className="flex max-h-72 short:max-h-32 flex-col gap-2 overflow-y-auto">
            {shown.map((item) => {
              const d = describeItem(item.data, fmt);
              const have = known.has(item.uid);
              return (
                <li key={item.uid} className="bg-bg-weak flex items-start gap-2.5 rounded-xl p-3">
                  {item.kind === 'task' ? <ListTodo size={16} className="text-text-weak mt-0.5 shrink-0" /> : <CalendarPlus size={16} className="text-text-weak mt-0.5 shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold break-words">{d.title}</div>
                    {d.when && <div className="text-text-weak">{d.when}</div>}
                    {d.where && (
                      <div className="text-text-weak flex items-center gap-1">
                        <MapPin size={12} className="shrink-0" />
                        <span className="break-words">{d.where}</span>
                      </div>
                    )}
                    {have && (
                      <div className="text-success mt-0.5 flex items-center gap-1 text-[0.8125rem]">
                        <Check size={12} /> Already in your calendar
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
            {parsed.items.length > shown.length && <li className="text-text-weak px-1">and {parsed.items.length - shown.length} more</li>}
          </ul>
          {events.length > 0 && (
            <label className="flex flex-col gap-1">
              <span className="text-text-weak text-[0.8125rem]">Calendar</span>
              <select className="field" value={effectiveEventCal} onChange={(e) => setEventCal(e.target.value)}>
                {eventCals.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tasks.length > 0 && (
            <label className="flex flex-col gap-1">
              <span className="text-text-weak text-[0.8125rem]">Task list</span>
              <select className="field" value={effectiveTaskList} onChange={(e) => setTaskList(e.target.value)}>
                {taskLists.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {parsed.invite && fresh.length > 0 && (
            <p className="text-text-hint text-[0.8125rem]">
              This is an invitation. Adding it here does not answer the organizer; to reply, accept it in Fastmail, which adds it to your calendar too.
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
