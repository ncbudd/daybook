// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

class FakeRecognition {
  static last: FakeRecognition;
  lang = '';
  interimResults = false;
  continuous = false;
  maxAlternatives = 1;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onerror?.({ error: 'aborted' });
    this.onend?.();
  }
  say(...parts: string[]) {
    this.onresult?.({ results: parts.map((p) => Object.assign([{ transcript: p }], { isFinal: false })) });
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('speech input in a browser', () => {
  it('is offered only where the browser has speech recognition', async () => {
    const { speechAvailable } = await import('./speech');
    expect(await speechAvailable()).toBe(false);
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    expect(await speechAvailable()).toBe(true);
  });

  it('passes the words along as they come and gives what was said when stopped', async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    const { startListening } = await import('./speech');
    const partials: string[] = [];
    const s = await startListening({ partial: (t) => partials.push(t) });
    const rec = FakeRecognition.last;
    expect(rec.started && rec.interimResults && rec.lang === 'en-US').toBe(true);
    rec.say('Dentist the 23rd');
    rec.say('Dentist the 23rd', ' at 1 p.m.');
    s.stop();
    expect(await s.done).toBe('Dentist the 23rd at 1 p.m.');
    expect(partials).toEqual(['Dentist the 23rd', 'Dentist the 23rd at 1 p.m.']);
  });

  it('gives nothing when cancelled, and a plain message when the microphone is refused', async () => {
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    const { startListening } = await import('./speech');
    const a = await startListening();
    FakeRecognition.last.say('half a sentence');
    a.cancel();
    expect(await a.done).toBe('');
    const b = await startListening();
    FakeRecognition.last.onerror?.({ error: 'not-allowed' });
    await expect(b.done).rejects.toThrow('Microphone access was refused.');
  });
});
