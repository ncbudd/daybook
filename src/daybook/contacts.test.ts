import { describe, expect, it, vi } from 'vitest';

// Dynamic imports of the store make the first tests slow when the whole suite runs at once.
vi.setConfig({ testTimeout: 20_000 });
import { formatAdr, matchScore, parseVCards, suggestLocalPlaces, suggestPeople, type Contact } from './contacts';
import { photonPlaces, toSuggestions } from './places';

const CARDS = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'FN:Ola Nordmann',
  'N:Nordmann;Ola;;;',
  'item1.EMAIL;TYPE=INTERNET:ola@example.org',
  'EMAIL;TYPE=work:ola.work@example.com',
  'ADR;TYPE=HOME:;;123 Peachtree St NE\\, Apt 4;Atlanta;GA;30303;USA',
  'END:VCARD',
  'BEGIN:VCARD',
  'VERSION:4.0',
  'N:Smith;Dr Jane;;;',
  'ORG:Henderson Dental',
  'ADR:;;2100 Henderson Mill Rd;Atlanta;GA;30345;',
  'END:VCARD',
  'BEGIN:VCARD',
  'VERSION:4.0',
  'KIND:group',
  'FN:Family',
  'EMAIL:family@example.org',
  'END:VCARD',
  'BEGIN:VCARD',
  'VERSION:3.0',
  'FN:Nobody',
  'END:VCARD',
].join('\r\n');

describe('vCards', () => {
  it('reads names, e-mails and addresses, and skips groups and empty cards', () => {
    const contacts = parseVCards(CARDS);
    expect(contacts).toEqual([
      { name: 'Ola Nordmann', emails: ['ola@example.org', 'ola.work@example.com'], addresses: ['123 Peachtree St NE, Apt 4, Atlanta, GA 30303, USA'] },
      { name: 'Dr Jane Smith', emails: [], addresses: ['2100 Henderson Mill Rd, Atlanta, GA 30345'], org: 'Henderson Dental' },
    ]);
  });

  it('unfolds long lines', () => {
    const folded = 'BEGIN:VCARD\r\nFN:A Very Long\r\n  Name\r\nEMAIL:a@b.co\r\nEND:VCARD';
    expect(parseVCards(folded)[0].name).toBe('A Very Long Name');
  });

  it('formats an address with what it has', () => {
    expect(formatAdr(';;1 Main St;Springfield;;;')).toBe('1 Main St, Springfield');
    expect(formatAdr('')).toBe('');
  });
});

describe('suggestions', () => {
  const contacts: Contact[] = [
    { name: 'Ola Nordmann', emails: ['ola@example.org'], addresses: ['123 Peachtree St, Atlanta'] },
    { name: 'Anna Olsen', emails: ['anna@example.org', 'anna.o@work.com'], addresses: [] },
    { name: 'Henderson Dental', emails: [], addresses: ['2100 Henderson Mill Rd, Atlanta, GA 30345'] },
  ];

  it('ranks the start of a word over the middle', () => {
    expect(matchScore('Ola Nordmann', 'ola')).toBe(3);
    expect(matchScore('Anna Olsen', 'ols')).toBe(2);
    expect(matchScore('Panola', 'ola')).toBe(1);
    expect(matchScore('Ola', '')).toBe(0);
    expect(matchScore('José', 'jose')).toBe(3);
  });

  it('suggests people by name or address, without those already added', () => {
    expect(suggestPeople('ol', contacts).map((p) => p.email)).toEqual(['ola@example.org', 'anna@example.org', 'anna.o@work.com']);
    expect(suggestPeople('anna', contacts, ['anna@example.org']).map((p) => p.email)).toEqual(['anna.o@work.com']);
    expect(suggestPeople('work.com', contacts).map((p) => p.email)).toEqual(['anna.o@work.com']);
    expect(suggestPeople('', contacts)).toEqual([]);
  });

  it('suggests places used before, then contacts\' addresses', () => {
    const history = [{ value: 'Panera Bread, 2100 Henderson Mill Rd', count: 3 }];
    const found = suggestLocalPlaces('hend', contacts, history);
    expect(found.map((f) => f.source)).toEqual(['history', 'contact']);
    expect(found[1]).toEqual({ value: '2100 Henderson Mill Rd, Atlanta, GA 30345', title: 'Henderson Dental', detail: '2100 Henderson Mill Rd, Atlanta, GA 30345', source: 'contact' });
    expect(suggestLocalPlaces('h', contacts, history)).toEqual([]);
  });

  it('reads OpenStreetMap results the way the server does', () => {
    const places = photonPlaces({ features: [{ properties: { name: 'Panera Bread', housenumber: '2100', street: 'Henderson Mill Road', city: 'Tucker', state: 'Georgia', postcode: '30345' } }] });
    expect(toSuggestions(places)).toEqual([{ value: 'Panera Bread, 2100 Henderson Mill Road, Tucker, Georgia 30345', title: 'Panera Bread', detail: '2100 Henderson Mill Road, Tucker, Georgia 30345', source: 'search' }]);
  });
});

describe('exact addresses and house numbers', () => {
  it('reads the Census geocoder: title case, state code and ZIP kept', async () => {
    const { censusPlaces } = await import('./places');
    const answer = { result: { addressMatches: [{ matchedAddress: '4414 W AZEELE ST, TAMPA, FL, 33609' }, { matchedAddress: 'broken' }] } };
    expect(censusPlaces(answer)).toEqual([{ name: '', address: '4414 W Azeele St, Tampa, FL 33609', label: '4414 W Azeele St, Tampa, FL 33609', exact: true }]);
    expect(censusPlaces(null)).toEqual([]);
  });

  it('shows an exact address as street over town', async () => {
    const { censusPlaces } = await import('./places');
    const [s] = toSuggestions(censusPlaces({ result: { addressMatches: [{ matchedAddress: '4414 W AZEELE ST, TAMPA, FL, 33609' }] } }));
    expect(s).toEqual({ value: '4414 W Azeele St, Tampa, FL 33609', title: '4414 W Azeele St', detail: 'Tampa, FL 33609', source: 'search' });
  });

  it('keeps the typed house number on a street without one, and one of each address', async () => {
    const { withHouseNumber, looksLikeStreetAddress } = await import('./places');
    const street = { name: '', address: 'West Azeele Street, Tampa, Florida 33609', label: 'West Azeele Street, Tampa, Florida 33609' };
    const shop = { name: 'Azeele Deli', address: 'West Azeele Street, Tampa', label: 'Azeele Deli, West Azeele Street, Tampa' };
    expect(withHouseNumber([street, street, shop], '4414 west azeele').map((p) => p.label)).toEqual(['4414 West Azeele Street, Tampa, Florida 33609', 'Azeele Deli, West Azeele Street, Tampa']);
    expect(withHouseNumber([street], 'azeele').map((p) => p.label)).toEqual(['West Azeele Street, Tampa, Florida 33609']);
    expect(looksLikeStreetAddress('4414 w azeele')).toBe(true);
    expect(looksLikeStreetAddress('panera')).toBe(false);
  });

  it('does not suggest what is typed back as a past place', () => {
    const history = [{ value: '4414 w azeele', count: 1, last: 1 }];
    expect(suggestLocalPlaces('4414 w azeele', [], history as never)).toEqual([]);
  });
});

describe('map links', () => {
  it('opens the phone maps app in the app, and the chosen map site in a browser', async () => {
    const { mapLink } = await import('./maps');
    const a = '4414 W Azeele St, Tampa, FL 33609';
    expect(mapLink(a, true)).toBe('geo:0,0?q=4414%20W%20Azeele%20St%2C%20Tampa%2C%20FL%2033609');
    expect(mapLink(a, false)).toBe('https://www.google.com/maps/search/?api=1&query=4414%20W%20Azeele%20St%2C%20Tampa%2C%20FL%2033609');
    expect(mapLink(a, false, 'apple')).toMatch(/^https:\/\/maps\.apple\.com\/\?q=4414/);
    expect(mapLink(a, false, 'osm')).toMatch(/^https:\/\/www\.openstreetmap\.org\/search\?query=4414/);
  });
});

describe('calendar files and links opened with Daybook', () => {
  it('turns webcal links into https feeds and refuses other schemes', async () => {
    const { feedUrl } = await import('./incoming');
    expect(feedUrl('webcal://example.com/team.ics')).toBe('https://example.com/team.ics');
    expect(feedUrl('webcals://example.com/a.ics')).toBe('https://example.com/a.ics');
    expect(feedUrl('https://example.com/a.ics')).toBe('https://example.com/a.ics');
    expect(feedUrl('javascript:alert(1)')).toBeNull();
    expect(feedUrl('file:///etc/passwd')).toBeNull();
  });

  it('opens the sheet for a calendar file and refuses anything else', async () => {
    const { handleIncoming, useIncoming, takeSubscriptionUrl } = await import('./incoming');
    handleIncoming({ kind: 'ics', text: 'not a calendar' });
    expect(useIncoming.getState().ics).toBeNull();
    handleIncoming({ kind: 'ics', text: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR', name: 'invite.ics' });
    expect(useIncoming.getState().ics?.name).toBe('invite.ics');
    handleIncoming({ kind: 'webcal', url: 'webcal://example.com/x.ics' });
    expect(useIncoming.getState().feed).toBe('https://example.com/x.ics');
    const { subscribeHere } = await import('./incoming');
    subscribeHere('https://example.com/x.ics');
    expect(useIncoming.getState().feed).toBeNull();
    expect(takeSubscriptionUrl()).toBe('https://example.com/x.ics');
    expect(takeSubscriptionUrl()).toBe('');
  });
});
