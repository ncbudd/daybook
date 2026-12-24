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
  'ORG:Oakwood Dental',
  'ADR:;;456 Oak Ave;Riverdale;NY;10471;',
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
      { name: 'Dr Jane Smith', emails: [], addresses: ['456 Oak Ave, Riverdale, NY 10471'], org: 'Oakwood Dental' },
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

  it('splits vCard lines on the first colon outside quoted parameter values', () => {
    const card = [
      'BEGIN:VCARD',
      'VERSION:4.0',
      'FN:Alex Rivera',
      'EMAIL;ALTID="urn:uuid:1234":alex@example.com',
      'ADR;LABEL="123 Main St: Apt 4":;;123 Main St;Springfield;IL;62701;USA',
      'END:VCARD',
    ].join('\r\n');
    expect(parseVCards(card)).toEqual([
      { name: 'Alex Rivera', emails: ['alex@example.com'], addresses: ['123 Main St, Springfield, IL 62701, USA'] },
    ]);
  });
});

describe('suggestions', () => {
  const contacts: Contact[] = [
    { name: 'Ola Nordmann', emails: ['ola@example.org'], addresses: ['123 Peachtree St, Atlanta'] },
    { name: 'Anna Olsen', emails: ['anna@example.org', 'anna.o@work.com'], addresses: [] },
    { name: 'Oakwood Dental', emails: [], addresses: ['456 Oak Ave, Riverdale, NY 10471'] },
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
    const history = [{ value: 'Panera Bread, 456 Oak Ave', count: 3 }];
    const found = suggestLocalPlaces('oak', contacts, history);
    expect(found.map((f) => f.source)).toEqual(['history', 'contact']);
    expect(found[1]).toEqual({ value: '456 Oak Ave, Riverdale, NY 10471', title: 'Oakwood Dental', detail: '456 Oak Ave, Riverdale, NY 10471', source: 'contact' });
    expect(suggestLocalPlaces('o', contacts, history)).toEqual([]);
  });

  it('reads OpenStreetMap results the way the server does', () => {
    const places = photonPlaces({ features: [{ properties: { name: 'Panera Bread', housenumber: '456', street: 'Oak Avenue', city: 'Riverdale', state: 'New York', postcode: '10471' } }] });
    expect(toSuggestions(places)).toEqual([{ value: 'Panera Bread, 456 Oak Avenue, Riverdale, New York 10471', title: 'Panera Bread', detail: '456 Oak Avenue, Riverdale, New York 10471', source: 'search' }]);
  });
});

describe('exact addresses and house numbers', () => {
  it('reads the Census geocoder: title case, state code and ZIP kept', async () => {
    const { censusPlaces } = await import('./places');
    const answer = { result: { addressMatches: [{ matchedAddress: '123 MAIN ST, SPRINGFIELD, IL, 62701' }, { matchedAddress: 'broken' }] } };
    expect(censusPlaces(answer)).toEqual([{ name: '', address: '123 Main St, Springfield, IL 62701', label: '123 Main St, Springfield, IL 62701', exact: true }]);
    expect(censusPlaces(null)).toEqual([]);
  });

  it('shows an exact address as street over town', async () => {
    const { censusPlaces } = await import('./places');
    const [s] = toSuggestions(censusPlaces({ result: { addressMatches: [{ matchedAddress: '123 MAIN ST, SPRINGFIELD, IL, 62701' }] } }));
    expect(s).toEqual({ value: '123 Main St, Springfield, IL 62701', title: '123 Main St', detail: 'Springfield, IL 62701', source: 'search' });
  });

  it('keeps the typed house number on a street without one, and one of each address', async () => {
    const { withHouseNumber, looksLikeStreetAddress } = await import('./places');
    const street = { name: '', address: 'Main Street, Springfield, Illinois 62701', label: 'Main Street, Springfield, Illinois 62701' };
    const shop = { name: 'Main St Deli', address: 'Main Street, Springfield', label: 'Main St Deli, Main Street, Springfield' };
    expect(withHouseNumber([street, street, shop], '123 main street').map((p) => p.label)).toEqual(['123 Main Street, Springfield, Illinois 62701', 'Main St Deli, Main Street, Springfield']);
    expect(withHouseNumber([street], 'main').map((p) => p.label)).toEqual(['Main Street, Springfield, Illinois 62701']);
    expect(looksLikeStreetAddress('123 main st')).toBe(true);
    expect(looksLikeStreetAddress('panera')).toBe(false);
  });

  it('does not suggest what is typed back as a past place', () => {
    const history = [{ value: '123 main st', count: 1, last: 1 }];
    expect(suggestLocalPlaces('123 main st', [], history as never)).toEqual([]);
  });
});

describe('map links', () => {
  it('opens the phone maps app in the app, and the chosen map site in a browser', async () => {
    const { mapLink } = await import('./maps');
    const a = '123 Main St, Springfield, IL 62701';
    expect(mapLink(a, true)).toBe('geo:0,0?q=123%20Main%20St%2C%20Springfield%2C%20IL%2062701');
    expect(mapLink(a, false)).toBe('https://www.google.com/maps/search/?api=1&query=123%20Main%20St%2C%20Springfield%2C%20IL%2062701');
    expect(mapLink(a, false, 'apple')).toMatch(/^https:\/\/maps\.apple\.com\/\?q=123/);
    expect(mapLink(a, false, 'osm')).toMatch(/^https:\/\/www\.openstreetmap\.org\/search\?query=123/);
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

describe('places of earlier events', () => {
  it('are read once for each version of the data, not at every key', async () => {
    const { useData } = await import('@/store/data');
    const { pastLocations } = await import('./contacts');
    const raw = (uid: string, place: string) => ({ url: uid, etag: '1', calendarId: 'c', data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, 'DTSTART:20261012T090000Z', ...(place ? [`LOCATION:${place}`] : []), 'SUMMARY:x', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n') });
    const objects = (list: ReturnType<typeof raw>[]) => useData.setState({ objects: { c: Object.fromEntries(list.map((o) => [o.url, o])) } });
    objects([raw('a', 'Library'), raw('b', 'Library'), raw('d', 'Pool'), raw('e', '')]);
    const first = pastLocations();
    expect(first.map((p) => [p.value, p.count])).toEqual([['Library', 2], ['Pool', 1]]);
    expect(pastLocations()).toBe(first);
    objects([raw('d', 'Pool')]);
    expect(pastLocations().map((p) => p.value)).toEqual(['Pool']);
    useData.setState({ objects: {} });
  });
});
