import { describe, expect, it } from 'vitest';
import { pendingBannerShown, pendingNoticeText, serverNameFor } from './OutboxUi';
import type { OutboxEntry } from '@/store/outbox';

const entry = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({ id: 'a', accountId: 'fm', calendarId: 'c', url: 'u', kind: 'create', etag: '', at: 1_000_000, state: 'pending', ...over });

describe('when the unsent-changes banner shows', () => {
  const t0 = 1_000_000;
  it('stays quiet for a change merely in flight, online', () => {
    expect(pendingBannerShown([entry()], false, t0 + 100)).toBe(false);
    expect(pendingBannerShown([entry()], false, t0 + 14_000)).toBe(false);
    expect(pendingBannerShown([], true, t0)).toBe(false);
  });
  it('shows offline, after a failed send, or once clearly slow', () => {
    expect(pendingBannerShown([entry()], true, t0 + 100)).toBe(true);
    expect(pendingBannerShown([entry({ stalled: true })], false, t0 + 100)).toBe(true);
    expect(pendingBannerShown([entry()], false, t0 + 15_000)).toBe(true);
  });
});

const fastmail = { id: 'fm', kind: 'caldav' as const, name: 'Fastmail', serverUrl: 'https://caldav.fastmail.com', managed: true };
const radicale = { id: 'rad', kind: 'caldav' as const, name: 'Radicale', serverUrl: 'http://127.0.0.1:5232' };
const accounts = [fastmail, radicale] as never;

describe('the unsent-changes wording', () => {
  it('names Fastmail only when every waiting change is for the Fastmail account', () => {
    expect(serverNameFor(['fm'], accounts)).toBe('Fastmail');
    expect(serverNameFor(['rad'], accounts)).toBe('the server');
    expect(serverNameFor(['fm', 'rad'], accounts)).toBe('the server');
    expect(serverNameFor([], accounts)).toBe('the server');
    expect(serverNameFor(['gone'], accounts)).toBe('the server');
  });

  it('says "the server" in the banner for another server and Fastmail for Fastmail', () => {
    expect(pendingNoticeText(1, false, false, 'the server')).toBe('1 change saved on this device. It’ll sync when Daybook can reach the server.');
    expect(pendingNoticeText(2, false, false, 'Fastmail')).toBe('2 changes saved on this device. They’ll sync when Daybook can reach Fastmail.');
    expect(pendingNoticeText(2, false, true, 'Fastmail')).toContain('you’re back online');
    expect(pendingNoticeText(1, true, false, 'Fastmail')).toContain('Syncing…');
  });
});
