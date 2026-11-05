// Daybook: calendar files and links opened with Daybook.
//   - An .ics file (an invitation attached to an email, a downloaded event):
//     the "Add to calendar" sheet (AddFromFile.tsx) shows what is in it and
//     adds it to a calendar of your choice.
//   - A webcal:// link (a calendar to subscribe to): the subscription dialog,
//     filled in.
// They come from Android (IncomingPlugin: "Open with Daybook", a tapped
// link), from the installed web app (the manifest's file and protocol
// handlers), or from a ?webcal= start URL.
import { create } from 'zustand';
import { useUi } from '@/store/ui';
import { startNewEvent } from '@/lib/actions';

export type Incoming = { kind: 'ics'; text: string; name?: string } | { kind: 'webcal'; url: string } | { kind: 'action'; action: 'new-event' };

interface IncomingState {
  ics: { text: string; name?: string } | null;
  /** A feed to subscribe to, waiting for the choice: in Fastmail, or on this device. */
  feed: string | null;
  /** The address for the subscription dialog to start with (taken once). */
  subscriptionUrl: string | null;
}

export const useIncoming = create<IncomingState>(() => ({ ics: null, feed: null, subscriptionUrl: null }));

/** webcal://host/feed.ics → https://host/feed.ics; anything else that is not http(s) → null. */
export function feedUrl(link: string): string | null {
  const text = link.trim();
  const m = /^webcals?:\/\/(.+)$/i.exec(text);
  const candidate = m ? `https://${m[1]}` : text;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

/** The largest calendar file taken in (an invitation is a few kB; a whole calendar a few MB). */
export const MAX_ICS_BYTES = 10 * 1024 * 1024;

export function handleIncoming(item: Incoming): void {
  // The widget's + (AgendaWidgetProvider.java): a new event, as the + in the app makes one.
  if (item.kind === 'action') {
    if (item.action === 'new-event') startNewEvent();
    return;
  }
  if (item.kind === 'ics') {
    if (!/BEGIN:VCALENDAR/i.test(item.text) || item.text.length > MAX_ICS_BYTES) {
      useUi.getState().toast('That file is not a calendar file Daybook can read.', 'error');
      return;
    }
    useIncoming.setState({ ics: { text: item.text, name: item.name } });
    return;
  }
  const url = feedUrl(item.url);
  if (!url) {
    useUi.getState().toast('That calendar link is not one Daybook can subscribe to.', 'error');
    return;
  }
  useIncoming.setState({ feed: url });
}

/** "Only on this device": the subscription dialog, filled in. */
export function subscribeHere(url: string): void {
  useIncoming.setState({ feed: null, subscriptionUrl: url });
  useUi.getState().openSubscriptionDialog(true);
}

/** The subscription dialog's starting address, once. */
export function takeSubscriptionUrl(): string {
  const url = useIncoming.getState().subscriptionUrl ?? '';
  if (url) useIncoming.setState({ subscriptionUrl: null });
  return url;
}

export function closeIncomingFile(): void {
  useIncoming.setState({ ics: null });
}
