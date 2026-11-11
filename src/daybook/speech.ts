// Daybook: speaking a quick add instead of typing it.
// On Android, the system's speech screen (SpeechInputPlugin): no microphone
// permission for the app. In a browser, the Web Speech API where there is one
// (Chrome, Edge, Safari); Firefox has none, so there is no mic button there.
import { registerPlugin } from '@capacitor/core';
import { isNative } from '@/lib/platform';

interface SpeechInputNative {
  available(): Promise<{ available: boolean }>;
  listen(options: { prompt?: string }): Promise<{ text: string }>;
}

const SpeechInput = registerPlugin<SpeechInputNative>('SpeechInput');

interface WebRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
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

/** Listens once; resolves with what was said ('' when nothing, or cancelled). */
export function listenOnce(prompt?: string): Promise<string> {
  if (isNative) return SpeechInput.listen({ prompt }).then((r) => (r.text ?? '').trim());
  const Ctor = webRecognition();
  if (!Ctor) return Promise.reject(new Error('Speech input is not available in this browser.'));
  return new Promise((resolve, reject) => {
    const rec = new Ctor();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    let text = '';
    rec.onresult = (e) => {
      text = e.results[0]?.[0]?.transcript ?? '';
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') resolve('');
      else reject(new Error(e.error === 'not-allowed' ? 'Microphone access was refused.' : "Couldn't hear that. Try again."));
    };
    rec.onend = () => resolve(text.trim());
    rec.start();
  });
}
