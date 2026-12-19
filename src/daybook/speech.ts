// Daybook: speaking a quick add instead of typing it.
// On Android, in the app (SpeechInputPlugin.start): the page shows its own
// listening state and the words as they come. That needs the microphone
// permission; refused, the system's speech screen listens instead (no
// permission for the app). In a browser, the Web Speech API where there is
// one (Chrome, Edge, Safari); Firefox has none, so there is no mic button.
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNative } from '@/lib/platform';

interface SpeechInputNative {
  available(): Promise<{ available: boolean; inApp?: boolean; screen?: boolean }>;
  start(): Promise<void>;
  stop(): Promise<void>;
  cancel(): Promise<void>;
  listen(options: { prompt?: string }): Promise<{ text: string }>;
  addListener(event: 'partial' | 'result', cb: (e: { text: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'level', cb: (e: { level: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'error', cb: (e: { code: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'ready', cb: () => void): Promise<PluginListenerHandle>;
}

const SpeechInput = registerPlugin<SpeechInputNative>('SpeechInput');

interface WebRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionCtor = new () => WebRecognition;

function webRecognition(): RecognitionCtor | undefined {
  const w = globalThis as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

/** Whether a mic button can work here. */
export async function speechAvailable(): Promise<boolean> {
  if (isNative) {
    try {
      return (await SpeechInput.available()).available;
    } catch {
      return false;
    }
  }
  return !!webRecognition();
}

export interface ListenEvents {
  /** The words so far, while listening. */
  partial?: (text: string) => void;
  /** How loud, 0 to 1 (Android only). */
  level?: (level: number) => void;
}

export interface Listening {
  /** Stops and keeps what was heard. */
  stop(): void;
  /** Stops and drops it. */
  cancel(): void;
  /** What was said ('' for nothing, or cancelled). The system's speech screen, when used, resolves this too. */
  done: Promise<string>;
  /** True when the system's speech screen took over (the app shows no listening state then). */
  screen: boolean;
}

const MESSAGES: Record<string, string> = {
  'not-allowed': 'Microphone access was refused.',
  network: "Couldn't reach speech recognition. Check your connection.",
};
const errorFor = (code: string) => new Error(MESSAGES[code] ?? "Couldn't hear that. Try again.");

/** The system's speech screen (Android, no permission needed). */
function viaScreen(prompt?: string): Listening {
  return { stop: () => {}, cancel: () => {}, screen: true, done: SpeechInput.listen({ prompt }).then((r) => (r.text ?? '').trim()) };
}

async function nativeListening(on: ListenEvents, prompt?: string): Promise<Listening> {
  const handles: Promise<PluginListenerHandle>[] = [];
  const cleanup = () => handles.forEach((h) => void h.then((x) => x.remove()).catch(() => {}));
  let settle!: { resolve: (t: string) => void; reject: (e: Error) => void };
  const done = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  let last = '';
  let finished = false;
  const finish = (fn: () => void) => {
    if (finished) return;
    finished = true;
    cleanup();
    fn();
  };
  handles.push(SpeechInput.addListener('partial', (e) => ((last = e.text ?? last), on.partial?.(last))));
  handles.push(SpeechInput.addListener('level', (e) => on.level?.(e.level)));
  handles.push(SpeechInput.addListener('result', (e) => finish(() => settle.resolve((e.text || last).trim()))));
  handles.push(
    SpeechInput.addListener('error', (e) =>
      finish(() => (e.code === 'no-speech' || e.code === 'aborted' ? settle.resolve(last.trim()) : settle.reject(errorFor(e.code)))),
    ),
  );
  try {
    await SpeechInput.start();
  } catch (err) {
    cleanup();
    // The microphone refused, or no recognizer to talk to: the speech screen needs neither.
    const code = (err as { code?: string }).code;
    if (code === 'DENIED' || code === 'UNAVAILABLE') return viaScreen(prompt);
    throw err;
  }
  return {
    screen: false,
    done,
    stop: () => void SpeechInput.stop().catch(() => {}),
    cancel: () => {
      void SpeechInput.cancel().catch(() => {});
      finish(() => settle.resolve(''));
    },
  };
}

function webListening(on: ListenEvents): Listening {
  const Ctor = webRecognition();
  if (!Ctor) throw new Error('Speech input is not available in this browser.');
  const rec = new Ctor();
  rec.lang = 'en-US';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let text = '';
  let cancelled = false;
  let finished = false;
  let settle!: { resolve: (t: string) => void; reject: (e: Error) => void };
  const done = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  const finish = (fn: () => void) => {
    if (finished) return;
    finished = true;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    fn();
  };
  rec.onresult = (e) => {
    if (cancelled) return;
    text = Array.from(e.results, (r) => r[0]?.transcript ?? '').join('');
    on.partial?.(text);
  };
  rec.onerror = (e) => {
    if (e.error === 'no-speech' || e.error === 'aborted') finish(() => settle.resolve(cancelled ? '' : text.trim()));
    else finish(() => settle.reject(errorFor(e.error)));
  };
  rec.onend = () => finish(() => settle.resolve(cancelled ? '' : text.trim()));
  rec.start();
  return {
    screen: false,
    done,
    stop: () => {
      try {
        rec.stop();
      } catch {
        /* already stopped */
      }
    },
    cancel: () => {
      cancelled = true;
      finish(() => settle.resolve(''));
      try {
        rec.abort();
      } catch {
        /* already stopped */
      }
    },
  };
}

/** Starts listening once. */
export function startListening(on: ListenEvents = {}, prompt?: string): Promise<Listening> {
  return isNative ? nativeListening(on, prompt) : Promise.resolve().then(() => webListening(on));
}
