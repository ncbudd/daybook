import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettings } from '@/store/settings';
import { DavHttpError, DavNetworkError, DirectFetchUnavailable, fetchFeedDirect, normalizeServerUrl, proxyTransport, sendsInClear } from './transport';

const TARGET = 'https://dav.example.com/calendars/me/';

function proxyAnswer(status: number, body: object | string, proxyError = true): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (proxyError) headers.set('x-dav-proxy-error', '1');
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

async function failure(answer: Response | Error): Promise<DavNetworkError> {
  vi.stubGlobal('fetch', vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  }));
  try {
    await proxyTransport()({ method: 'PROPFIND', url: TARGET });
  } catch (err) {
    expect(err).toBeInstanceOf(DavNetworkError);
    return err as DavNetworkError;
  }
  throw new Error('no failure');
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSettings.getState().update({});
});

describe('proxyTransport', () => {
  it('words the proxy\'s own refusals in the user\'s language', async () => {
    useSettings.getState().update({});
    expect((await failure(proxyAnswer(502, { error: 'Upstream request failed: ECONNREFUSED', code: 'upstream' }))).message).toBe('No connection to the calendar server (ECONNREFUSED).');
    expect((await failure(proxyAnswer(403, { error: 'Host dav.example.com is not allowed by CALENDAR_PROXY_ALLOW', code: 'host-not-allowed' }))).message).toBe('The built-in proxy of this server does not connect to dav.example.com.');
    vi.stubGlobal('fetch', vi.fn(async () => proxyAnswer(403, { error: 'Port 25 belongs to other protocols than DAV', code: 'port-not-allowed' })));
    await expect(proxyTransport()({ method: 'PROPFIND', url: 'https://dav.example.com:25/' })).rejects.toThrow('The built-in proxy does not connect to port 25, which belongs to services other than calendars.');
  });

  it.each([
    ['https-required', 400, 'The built-in proxy connects to dav.example.com only over https://, so that the password does not cross the internet unencrypted. Change the server address to https://.'],
    ['misdirected', 421, 'The app’s server does not relay requests for the address this page was opened at. Open the app at its usual address.'],
  ] as const)('words the newer refusals too (%s, %s)', async (code, status, text) => {
    expect((await failure(proxyAnswer(status, { error: 'The proxy says so in English', code }))).message).toBe(text);
  });

  it('passes on refusals it has no text for, and answers that are not JSON, cut short', async () => {
    expect((await failure(proxyAnswer(405, { error: 'Method TRACE is not supported by the proxy', code: 'method' }))).message).toBe('Method TRACE is not supported by the proxy');
    expect((await failure(proxyAnswer(400, '<html><body><h1>Bad request</h1></body></html>'))).message).toBe('Bad request');
    // Whatever arrives ends up in the account's error, which is stored: never as much as was sent.
    const page = `<html><body>${'<p>gateway</p>'.repeat(80_000)}</body></html>`;
    expect((await failure(proxyAnswer(502, page))).message.length).toBeLessThanOrEqual(200);
    expect((await failure(proxyAnswer(403, { error: 'x'.repeat(1_000_000), code: 'cross-site' }))).message.length).toBeLessThanOrEqual(200);
  });

  it('turns a request the proxy refuses as too large into an HTTP error, not a lost connection (audit BUG-9)', async () => {
    useSettings.getState().update({});
    vi.stubGlobal('fetch', vi.fn(async () => proxyAnswer(413, { error: 'Request body too large', code: 'too-large' })));
    const err = await proxyTransport()({ method: 'PUT', url: TARGET, body: 'x' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DavHttpError);
    expect(err).toMatchObject({ status: 413 });
  });

  it('tells a reverse proxy in front of the app\'s server apart from the calendar server', async () => {
    // nginx answers for the app's server when that is down: nothing of the proxy's on it.
    const nginx = '<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center><hr><center>nginx</center></body></html>';
    for (const status of [502, 503, 504]) {
      expect((await failure(proxyAnswer(status, nginx, false))).message).toBe('The app’s server could not be reached. Check the internet connection.');
    }
    // The same status relayed from the calendar server is that server's answer, for the client to word.
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`<html>${'x'.repeat(6 * 1024 * 1024)}</html>`, { status: 502, headers: { 'x-dav-proxy-relay': '1' } })));
    const relayed = await proxyTransport()({ method: 'PROPFIND', url: TARGET });
    expect(relayed.status).toBe(502);
  });

  it('turns a lost connection and an answer cut off half-way into network errors', async () => {
    expect((await failure(new TypeError('Failed to fetch'))).message).toMatch(/server could not be reached/);
    const cut = new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError('network error')) }), { status: 207 });
    expect((await failure(cut)).message).toBe('The connection broke while the answer was arriving (network error).');
  });

  it('hands over the server\'s own answers as they are', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<multistatus/>', { status: 207, headers: { 'x-dav-location': 'https://dav.example.com/x/' } })));
    const answer = await proxyTransport()({ method: 'PROPFIND', url: TARGET });
    expect(answer).toMatchObject({ status: 207, body: '<multistatus/>', location: 'https://dav.example.com/x/' });
  });
});

describe('fetchFeedDirect', () => {
  const FEED = 'https://feeds.example.net/basic.ics';
  /** A body sent in `chunks` pieces of `size` bytes, without a length. */
  const streamed = (chunks: number, size: number) =>
    new Response(
      new ReadableStream({
        pull(controller) {
          if (chunks-- > 0) controller.enqueue(new Uint8Array(size).fill(65));
          else controller.close();
        },
      }),
    );

  it('reads the answer as text, any status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('BEGIN:VCALENDAR X-NAME:Zażółć', { status: 200 })));
    expect(await fetchFeedDirect(FEED)).toMatchObject({ status: 200, body: 'BEGIN:VCALENDAR X-NAME:Zażółć' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 403 })));
    expect(await fetchFeedDirect(FEED)).toMatchObject({ status: 403, body: 'no' });
  });

  it('says the browser could not fetch it when fetch fails (CORS, network)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(fetchFeedDirect(FEED)).rejects.toBeInstanceOf(DirectFetchUnavailable);
  });

  it('stops a body without a length once it passes the limit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => streamed(10, 1000)));
    expect((await fetchFeedDirect(FEED, { maxBytes: 10_000 })).body).toHaveLength(10_000);
    vi.stubGlobal('fetch', vi.fn(async () => streamed(11, 1000)));
    const err = await fetchFeedDirect(FEED, { maxBytes: 10_000 }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(DavNetworkError);
    expect(err).not.toBeInstanceOf(DirectFetchUnavailable);
  });

  it('gives up after the time limit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))),
    );
    const err = await fetchFeedDirect(FEED, { timeoutMs: 20 }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(DavNetworkError);
    expect((err as Error).message).toBe('The subscribed calendar did not load in time.');
  });
});

describe('sendsInClear', () => {
  it('is true for plain http to a host on the internet', () => {
    for (const url of ['http://dav.example.com/', 'HTTP://Dav.Example.com:8080/dav', 'http://203.0.113.7/', 'http://[2001:db8::1]/', 'http://172.32.0.1/', 'http://192.169.0.1/', 'http://nas.local.example.com/']) {
      expect(sendsInClear(url), url).toBe(true);
    }
  });

  it('is false for https, no scheme (read as https) and the local network', () => {
    for (const url of [
      'https://dav.example.com/',
      'dav.example.com',
      'posteo.de:8443/',
      'http://localhost:5232/',
      'http://radicale.localhost/',
      'http://127.0.0.1:5232/',
      'http://10.0.0.5/',
      'http://172.16.4.2/',
      'http://192.168.1.10:5232/',
      'http://169.254.10.1/',
      'http://100.101.102.103/',
      'http://[::1]:5232/',
      'http://[fd12:3456::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:192.168.1.10]/',
      'http://nas.local/',
      'http://nas.lan/',
      'http://nas.home.arpa/',
      'http://nas/',
      '',
      undefined,
      'http://',
    ]) {
      expect(sendsInClear(url), String(url)).toBe(false);
    }
  });
});

describe('normalizeServerUrl', () => {
  it('reads an address as discovery does', () => {
    expect(normalizeServerUrl(' posteo.de:8443/ ')).toBe('https://posteo.de:8443/');
    expect(normalizeServerUrl('localhost:5232')).toBe('https://localhost:5232/');
    expect(normalizeServerUrl('http://localhost:5232/')).toBe('http://localhost:5232/');
    expect(normalizeServerUrl('https://Dav.Example.com/dav.php')).toBe('https://dav.example.com/dav.php');
  });

  it('refuses a user name or password in the address', () => {
    expect(() => normalizeServerUrl('https://anna:secret@dav.example.com/')).toThrow('Enter the user name and password in their own fields');
    expect(() => normalizeServerUrl('anna@dav.example.com')).toThrow(DavNetworkError);
    expect(() => normalizeServerUrl('ftp://dav.example.com/')).toThrow(DavNetworkError);
  });
});
