import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DavRequest } from '@/lib/dav/transport';

vi.setConfig({ testTimeout: 20_000 });

const requests: DavRequest[] = [];
const ms = (body: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">${body}</d:multistatus>`;
let extraCard = '';
let holdReport: Promise<void> | undefined;
/** The server's mark of the address book's state, when it gives one. */
let ctag: string | undefined;
/** The next look at the address books finds nothing there. */
let homeGone = false;

const answer = (req: DavRequest) => {
  const u = new URL(req.url);
  if (req.method === 'PROPFIND' && u.pathname === '/dav/') return ms('<d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/dav/principals/user/anna_b@example.org/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>');
  if (req.method === 'PROPFIND' && u.pathname === '/dav/principals/user/anna_b@example.org/') return ms('<d:response><d:href>/dav/principals/user/anna_b@example.org/</d:href><d:propstat><d:prop><card:addressbook-home-set><d:href>/dav/addressbooks/user/anna_b@example.org/</d:href></card:addressbook-home-set></d:prop></d:propstat></d:response>');
  if (req.method === 'PROPFIND' && u.pathname === '/dav/addressbooks/user/anna_b@example.org/') {
    if (homeGone) {
      homeGone = false;
      return '';
    }
    // The home itself has "addressbooks" in its path but is a plain collection: only Default is a book.
    return ms(
      '<d:response><d:href>/dav/addressbooks/user/anna_b@example.org/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
        '<d:response><d:href>/dav/addressbooks/user/anna_b@example.org/Default/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype>' +
        (ctag ? `<cs:getctag xmlns:cs="http://calendarserver.org/ns/">${ctag}</cs:getctag>` : '') +
        '</d:prop></d:propstat></d:response>',
    );
  }
  if (req.method === 'REPORT' && u.pathname.endsWith('/Default/')) {
    return ms(
      '<d:response><d:href>/x.vcf</d:href><d:propstat><d:prop><card:address-data>BEGIN:VCARD&#13;\nVERSION:3.0&#13;\nFN:Ola &amp; Kari&#13;\nEMAIL:ola@example.org&#13;\nEND:VCARD&#13;\n</card:address-data></d:prop></d:propstat></d:response>' +
        extraCard,
    );
  }
  return '';
};

vi.mock('@/lib/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/platform')>()),
  transportFor: () => async (req: DavRequest) => {
    requests.push(req);
    if (req.method === 'REPORT' && holdReport) await holdReport;
    const body = answer(req);
    return { status: body ? 207 : 404, headers: new Headers(), body };
  },
}));

describe('fetchContacts', () => {
  it('discovers the address books the way Fastmail lays them out and reads the cards', async () => {
    extraCard = '';
    const { fetchContacts } = await import('./contacts');
    const contacts = await fetchContacts({ id: 'a', kind: 'caldav', name: 'Fastmail', username: 'anna.b@example.org', useProxy: true, managed: true });
    expect(contacts).toEqual([{ name: 'Ola & Kari', emails: ['ola@example.org'], addresses: [] }]);
    expect(requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'PROPFIND /dav/',
      'PROPFIND /dav/principals/user/anna_b@example.org/',
      'PROPFIND /dav/addressbooks/user/anna_b@example.org/',
      'REPORT /dav/addressbooks/user/anna_b@example.org/Default/',
    ]);
    // The server-managed account sends no password of its own; the relay adds the server's.
    expect(requests[0].headers?.Authorization).toBe(`Basic ${btoa('anna.b@example.org:')}`);
  });

  it('strips CDATA wrappers without entity-decoding CDATA content', async () => {
    extraCard =
      '<d:response><d:href>/c.vcf</d:href><d:propstat><d:prop><card:address-data><![CDATA[BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sam &amp; Alex\r\nEMAIL:sam@example.org\r\nEND:VCARD]]></card:address-data></d:prop></d:propstat></d:response>';
    try {
      const { fetchContacts } = await import('./contacts');
      const contacts = await fetchContacts({ id: 'a', kind: 'caldav', name: 'Fastmail', username: 'anna.b@example.org', useProxy: true, managed: true });
      expect(contacts[1]).toEqual({ name: 'Sam &amp; Alex', emails: ['sam@example.org'], addresses: [] });
    } finally {
      extraCard = '';
    }
  });

  it('loadContacts discards results if the contacts account was removed while fetching', async () => {
    const { loadContacts, useContacts } = await import('./contacts');
    const { useData } = await import('@/store/data');
    useContacts.setState({ contacts: [], fetchedAt: 0, loaded: true });
    useData.setState({
      accounts: [{ id: 'fm-1', kind: 'caldav', name: 'Fastmail', username: 'anna.b@example.org', useProxy: true, managed: true }],
    });
    let release!: () => void;
    holdReport = new Promise<void>((r) => (release = r));
    try {
      const p = loadContacts(true);
      await vi.waitFor(() => expect(requests.some((r) => r.method === 'REPORT')).toBe(true));
      // Account removed before REPORT finishes.
      useData.setState({ accounts: [] });
      release();
      await p;
      expect(useContacts.getState().contacts).toEqual([]);
    } finally {
      holdReport = undefined;
      useData.setState({ accounts: [] });
    }
  });
});

describe('contacts that have not changed', () => {
  const account = { id: 'fm-1', kind: 'caldav' as const, name: 'Fastmail', username: 'anna.b@example.org', useProxy: true, managed: true };
  const asked = () => requests.map((r) => `${r.method} ${new URL(r.url).pathname.split('/').slice(-2).join('/')}`);
  const HOME = 'PROPFIND anna_b@example.org/';
  const DEFAULT = 'REPORT Default/';

  async function start() {
    const { loadContacts, useContacts } = await import('./contacts');
    const { useData } = await import('@/store/data');
    useContacts.setState({ contacts: [], fetchedAt: 0, seen: undefined, loaded: true });
    useData.setState({ accounts: [account] });
    ctag = 'one';
    requests.length = 0;
    await loadContacts(false, 0);
    expect(asked()).toHaveLength(4);
    requests.length = 0;
    return { load: (force = false) => loadContacts(force, 0), state: () => useContacts.getState(), useData };
  }
  afterEach(async () => {
    ctag = undefined;
    homeGone = false;
    (await import('@/store/data')).useData.setState({ accounts: [] });
  });

  it('cost one small request, and are kept', async () => {
    const { load, state } = await start();
    const had = state().contacts;
    expect(had).toHaveLength(1);
    await load();
    expect(asked()).toEqual([HOME]);
    expect(state().contacts).toBe(had);
  });

  it('are downloaded again once the server says something changed', async () => {
    const { load } = await start();
    ctag = 'two';
    await load();
    expect(asked()).toEqual([HOME, DEFAULT]);
  });

  it('are downloaded whole when asked for by hand', async () => {
    const { load } = await start();
    await load(true);
    expect(asked()).toHaveLength(4);
  });

  it('are downloaded every time from a server that does not say', async () => {
    const { load } = await start();
    ctag = undefined;
    await load();
    await load();
    expect(asked()).toEqual([HOME, DEFAULT, HOME, DEFAULT]);
  });

  it('are looked for again from the start when they are no longer where they were', async () => {
    const { load, state } = await start();
    homeGone = true;
    await load();
    // Not found there; found again, and as it turns out unchanged.
    expect(asked()).toEqual([HOME, 'PROPFIND dav/', HOME, HOME]);
    expect(state().contacts).toHaveLength(1);
  });

  it('of another account are never taken for these', async () => {
    const { load, useData } = await start();
    useData.setState({ accounts: [{ ...account, id: 'fm-2' }] });
    await load();
    expect(asked()).toHaveLength(4);
  });

  it('go with their account when another one is left, however fresh they are', async () => {
    const { state, useData } = await start();
    const { loadContacts } = await import('./contacts');
    useData.setState({ accounts: [{ ...account, id: 'fm-2' }] });
    const done = loadContacts();
    expect(state().contacts).toEqual([]);
    await done;
    expect(asked()).toHaveLength(4);
    expect(state().contacts).toHaveLength(1);
    requests.length = 0;
    await loadContacts();
    expect(asked()).toEqual([]);
  });
});
