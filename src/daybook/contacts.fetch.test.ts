import { describe, expect, it, vi } from 'vitest';
import type { DavRequest } from '@/lib/dav/transport';

const requests: DavRequest[] = [];
const ms = (body: string) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">${body}</d:multistatus>`;
const answer = (req: DavRequest) => {
  const u = new URL(req.url);
  if (req.method === 'PROPFIND' && u.pathname === '/dav/') return ms('<d:response><d:href>/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/dav/principals/user/anna_b@example.org/</d:href></d:current-user-principal></d:prop></d:propstat></d:response>');
  if (req.method === 'PROPFIND' && u.pathname === '/dav/principals/user/anna_b@example.org/') return ms('<d:response><d:href>/dav/principals/user/anna_b@example.org/</d:href><d:propstat><d:prop><card:addressbook-home-set><d:href>/dav/addressbooks/user/anna_b@example.org/</d:href></card:addressbook-home-set></d:prop></d:propstat></d:response>');
  if (req.method === 'PROPFIND' && u.pathname === '/dav/addressbooks/user/anna_b@example.org/') {
    // The home itself has "addressbooks" in its path but is a plain collection: only Default is a book.
    return ms(
      '<d:response><d:href>/dav/addressbooks/user/anna_b@example.org/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat></d:response>' +
        '<d:response><d:href>/dav/addressbooks/user/anna_b@example.org/Default/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><card:addressbook/></d:resourcetype></d:prop></d:propstat></d:response>',
    );
  }
  if (req.method === 'REPORT' && u.pathname.endsWith('/Default/')) {
    return ms('<d:response><d:href>/x.vcf</d:href><d:propstat><d:prop><card:address-data>BEGIN:VCARD&#13;\nVERSION:3.0&#13;\nFN:Ola &amp; Kari&#13;\nEMAIL:ola@example.org&#13;\nEND:VCARD&#13;\n</card:address-data></d:prop></d:propstat></d:response>');
  }
  return '';
};

vi.mock('@/lib/platform', async (orig) => ({
  ...(await orig<typeof import('@/lib/platform')>()),
  transportFor: () => async (req: DavRequest) => {
    requests.push(req);
    const body = answer(req);
    return { status: body ? 207 : 404, headers: new Headers(), body };
  },
}));

describe('fetchContacts', () => {
  it('discovers the address books the way Fastmail lays them out and reads the cards', async () => {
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
});
