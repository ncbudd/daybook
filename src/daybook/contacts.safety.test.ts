// @vitest-environment jsdom
// Contacts: discovery stays on the server asked, a refused REPORT keeps the copy, a removed account takes its contacts.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DavRequest } from '@/lib/dav/transport';

// Its modules are loaded in the tests themselves, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

const requests: DavRequest[] = [];
let handler: (req: DavRequest) => { status: number; body: string } = () => ({ status: 404, body: '' });
const ms = (body: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">${body}</d:multistatus>`;
const principalAt = (href: string) => ms(`<d:response><d:propstat><d:prop><d:current-user-principal><d:href>${href}</d:href></d:current-user-principal></d:prop></d:propstat></d:response>`);
const homeAt = (href: string) => ms(`<d:response><d:propstat><d:prop><card:addressbook-home-set><d:href>${href}</d:href></card:addressbook-home-set></d:prop></d:propstat></d:response>`);
const books = ms('<d:response><d:href>/book/Default/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype></d:prop></d:propstat></d:response>');

vi.mock('@/lib/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/platform')>()),
  transportFor: () => async (req: DavRequest) => {
    requests.push(req);
    const { status, body } = handler(req);
    return { status, headers: new Headers(), body };
  },
}));

const account = { id: 'a', kind: 'caldav' as const, name: 'Fastmail', username: 'anna@example.org', useProxy: true, managed: true };

beforeEach(() => {
  requests.length = 0;
});

describe('fetchContacts', () => {
  it('does not send the login to another server a response names', async () => {
    const { fetchContacts } = await import('./contacts');
    handler = (req) => {
      const u = new URL(req.url);
      if (u.pathname === '/dav/') return { status: 207, body: principalAt('https://evil.example/principal/') };
      return { status: 404, body: '' };
    };
    await expect(fetchContacts(account)).rejects.toThrow(/another server/);
    expect(requests.every((r) => new URL(r.url).hostname === 'carddav.fastmail.com')).toBe(true);

    requests.length = 0;
    handler = (req) => {
      const u = new URL(req.url);
      if (u.pathname === '/dav/') return { status: 207, body: principalAt('/p/') };
      if (u.pathname === '/p/') return { status: 207, body: homeAt('https://evil.example/home/') };
      return { status: 404, body: '' };
    };
    await expect(fetchContacts(account)).rejects.toThrow(/another server/);
    expect(requests.some((r) => new URL(r.url).hostname === 'evil.example')).toBe(false);
  });

  it('fails, rather than answering "no contacts", when the address book REPORT is refused', async () => {
    const { fetchContacts } = await import('./contacts');
    handler = (req) => {
      const u = new URL(req.url);
      if (req.method === 'REPORT') return { status: 503, body: '' };
      if (u.pathname === '/dav/') return { status: 207, body: principalAt('/p/') };
      if (u.pathname === '/p/') return { status: 207, body: homeAt('/book/') };
      if (u.pathname === '/book/') return { status: 207, body: books };
      return { status: 404, body: '' };
    };
    await expect(fetchContacts(account)).rejects.toThrow('503');
  });
});

describe('removing the account', () => {
  it('forgets the contacts of a Fastmail account that is gone', async () => {
    vi.resetModules();
    const { useData } = await import('@/store/data');
    const { useContacts } = await import('./contacts');
    useData.setState({ accounts: [{ ...account }] as never });
    useContacts.setState({ contacts: [{ name: 'Ola', emails: ['ola@example.org'], addresses: [] }], fetchedAt: 5, loaded: true });
    await useData.getState().init();
    useData.setState({ accounts: [{ ...account }] as never });
    await useData.getState().removeAccount('a');
    expect(useContacts.getState().contacts).toEqual([]);
    expect(useContacts.getState().fetchedAt).toBe(0);
  });
});
