import { describe, expect, it } from 'vitest';
import { pendingNoticeText, serverNameFor } from './OutboxUi';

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
