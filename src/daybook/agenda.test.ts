import { describe, expect, it } from 'vitest';
import { summaryReminders } from './agenda';

describe('summaryReminders', () => {
  it('sets one a morning for the coming week, keyed by date as the phone keys them', () => {
    const now = new Date(2026, 10, 5, 8, 0); // past today's 7:00
    const r = summaryReminders(true, 7 * 60, now);
    expect(r).toHaveLength(7);
    expect(r[0]).toEqual({ key: 'daybook-summary|2026-11-06', at: new Date(2026, 10, 6, 7, 0).getTime(), title: 'Morning summary', body: '', floating: true });
    expect(summaryReminders(true, 7 * 60, new Date(2026, 10, 5, 6, 0))[0].key).toBe('daybook-summary|2026-11-05');
    expect(summaryReminders(false, 420, now)).toEqual([]);
  });
});
