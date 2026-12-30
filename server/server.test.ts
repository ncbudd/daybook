import { readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, open, rm, stat, symlink, utimes, writeFile, type FileHandle } from 'node:fs/promises';
import { request, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { appUrl, resolveLinks, resolvePublicConfig } from './publicConfig.mjs';
import { contentSecurityPolicy, hstsFromEnv, PERMISSIONS_POLICY, securityHeaders } from './securityHeaders.mjs';
import { LINKS_META, STOP_GRACE, createAppServer, createRequestHandler, handleRequest, isInsideRoot, linksInjector, stopGracefully } from './server.mjs';

// Declared in src/vite-env.d.ts, which is outside this folder's type-check.
declare const __APP_VERSION__: string;
declare const __APP_URL__: string;
declare const __APP_LINKS__: Record<string, string>;

const SHELL = '<!doctype html><html><head><title>Calendar</title></head><body><div id="root"></div></body></html>';

describe('public configuration', () => {
  it('serves localhost by default', () => {
    expect(resolvePublicConfig({})).toEqual({ appUrl: 'http://localhost:8787' });
    // A build argument that was left empty is not an override.
    expect(resolvePublicConfig({ VITE_APP_URL: ' ' }).appUrl).toBe('http://localhost:8787');
  });

  it('takes overrides from the environment', () => {
    expect(resolvePublicConfig({ VITE_APP_URL: 'https://calendar.example.com/' })).toEqual({ appUrl: 'https://calendar.example.com' });
  });

  it.each([{ VITE_APP_URL: 'calendar.example.com' }, { VITE_APP_URL: 'ftp://calendar.example.com' }, { VITE_APP_URL: 'https://user:pw@calendar.example.com' }, { VITE_APP_URL: 'https://calendar.example.com/?x=1' }])(
    'refuses %o',
    (env) => {
      expect(() => resolvePublicConfig(env)).toThrow(/VITE_/);
    },
  );

  it('names no legal page until the build is told one', () => {
    expect(resolveLinks({})).toEqual({ privacy: '', terms: '', contact: '' });
    expect(resolveLinks({ VITE_PRIVACY_URL: ' ', VITE_TERMS_URL: '' }).privacy).toBe('');
  });

  it('takes the links the app shows from the environment', () => {
    expect(
      resolveLinks({
        VITE_PRIVACY_URL: 'https://example.org/privacy',
        VITE_TERMS_URL: 'https://example.org/terms?lang=en#top',
        VITE_CONTACT_URL: 'mailto:hello@example.org',
      }),
    ).toEqual({
      privacy: 'https://example.org/privacy',
      terms: 'https://example.org/terms?lang=en#top',
      contact: 'mailto:hello@example.org',
    });
    // Written as a browser writes it, so it cannot leave the attribute it goes into.
    expect(resolveLinks({ VITE_TERMS_URL: 'https://example.org/a"b<c' }).terms).toBe('https://example.org/a%22b%3Cc');
  });

  it.each([
    { VITE_PRIVACY_URL: 'example.org/privacy' },
    { VITE_TERMS_URL: 'javascript:alert(1)' },
    { VITE_TERMS_URL: 'https://user:pw@example.org/terms' },
    { VITE_PRIVACY_URL: 'mailto:hello@example.org' },
    { VITE_CONTACT_URL: 'mailto:nobody' },
    { VITE_CONTACT_URL: 'data:text/html,hi' },
  ])('refuses the link %o', (env) => {
    expect(() => resolveLinks(env)).toThrow(/VITE_/);
  });

  it('is compiled into the code under test as well', () => {
    expect(__APP_URL__).toBe(appUrl);
    expect(__APP_LINKS__).toEqual(resolveLinks());
    expect(__APP_VERSION__).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe('security headers', () => {
  it('allow only same-origin scripts and nothing inline', () => {
    const policy = contentSecurityPolicy();
    expect(policy.split('; ')).toEqual([
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "connect-src 'self' https: http:",
      "worker-src 'self'",
      "manifest-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ]);
  });

  it('leave out of the <meta> policy what browsers reject there', () => {
    const meta = contentSecurityPolicy({ meta: true });
    expect(meta).not.toContain('frame-ancestors');
    expect(`${meta}; frame-ancestors 'none'`).toBe(contentSecurityPolicy());
    // Goes into an attribute as it is.
    expect(meta).not.toMatch(/["<>&]/);
  });

  it('carry HSTS unless it is switched off', () => {
    expect(securityHeaders({ hsts: hstsFromEnv({}) })['strict-transport-security']).toBe('max-age=63072000; includeSubDomains');
    expect(hstsFromEnv({ CALENDAR_HSTS: 'max-age=300' })).toBe('max-age=300');
    expect(hstsFromEnv({ CALENDAR_HSTS: 'off' })).toBeNull();
    expect(() => hstsFromEnv({ CALENDAR_HSTS: 'max-age=1\r\nx: y' })).toThrow();
    expect(securityHeaders({ hsts: false })).not.toHaveProperty('strict-transport-security');
  });
});

describe('server', () => {
  let dir: string;
  let server: Server;
  let port: number;

  interface Reply {
    status: number;
    headers: IncomingHttpHeaders;
    body: string;
    raw: Buffer;
  }

  /** `path` goes on the wire as it is: no client-side normalisation. */
  function get(path: string, options: { method?: string; headers?: Record<string, string>; port?: number } = {}) {
    return new Promise<Reply>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: options.port ?? port, path, method: options.method ?? 'GET', headers: options.headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: raw.toString(), raw });
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  const listen = (s: Server) => new Promise<number>((resolve) => s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)));

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'calendar-server-'));
    const root = join(dir, 'dist');
    await mkdir(join(root, 'assets'), { recursive: true });
    await mkdir(join(root, 'icons'));
    await mkdir(join(root, '.well-known'));
    await writeFile(join(dir, 'secret.txt'), 'outside the web root');
    await writeFile(join(root, 'index.html'), SHELL);
    await writeFile(join(root, 'sw.js'), 'self.skipWaiting();');
    await writeFile(join(root, 'manifest.webmanifest'), '{}');
    await writeFile(join(root, 'THIRD-PARTY-NOTICES.txt'), 'notices');
    await writeFile(join(root, '.env'), 'SECRET=1');
    await writeFile(join(root, '.well-known', 'security.txt'), 'Contact: mailto:security@example.com');
    await writeFile(join(root, 'icons', 'icon-192.webp'), 'webp');
    await writeFile(join(root, 'assets', 'index-abc123.js'), 'console.log(1);');
    server = createAppServer({ root, headers: securityHeaders({ hsts: hstsFromEnv({}) }) });
    port = await listen(server);
  });

  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('can be imported without starting to listen', () => {
    expect(typeof handleRequest).toBe('function');
    expect(typeof createRequestHandler()).toBe('function');
    expect(createAppServer().listening).toBe(false);
    // A request sent a byte at a time must not hold its connection for Node's 60 s and 300 s.
    expect(createAppServer().headersTimeout).toBe(15_000);
    expect(createAppServer().requestTimeout).toBe(120_000);
    // Longer than the reverse proxies keep an idle connection for their next request (cloudflared 90 s, Caddy 120 s):
    // one that is closed here first fails that request now and then, and a PUT or REPORT is not sent again by itself.
    expect(createAppServer().keepAliveTimeout).toBeGreaterThan(120_000);
  });

  describe('headers', () => {
    it('locks every static response down', async () => {
      for (const path of ['/', '/assets/index-abc123.js', '/missing.txt', '/..%2fsecret.txt']) {
        const { headers } = await get(path);
        expect(headers['content-security-policy'], path).toBe(contentSecurityPolicy());
        expect(headers['strict-transport-security'], path).toBe('max-age=63072000; includeSubDomains');
        expect(headers['x-content-type-options'], path).toBe('nosniff');
        expect(headers['x-frame-options'], path).toBe('DENY');
        expect(headers['referrer-policy'], path).toBe('no-referrer');
        expect(headers['cross-origin-opener-policy'], path).toBe('same-origin');
        expect(headers['cross-origin-resource-policy'], path).toBe('same-origin');
        expect(headers['permissions-policy'], path).toBe(PERMISSIONS_POLICY);
      }
    });

    it('switches off the powerful features the app does not use, and only those', () => {
      const features = PERMISSIONS_POLICY.split(', ');
      for (const feature of ['camera', 'geolocation', 'payment', 'usb', 'display-capture', 'bluetooth', 'serial', 'hid', 'midi', 'publickey-credentials-get']) {
        expect(features).toContain(`${feature}=()`);
      }
      expect(features).toContain('microphone=(self)');
      // Copying to the clipboard and fullscreen must keep working.
      expect(PERMISSIONS_POLICY).not.toMatch(/clipboard|fullscreen|web-share/);
      expect(features.filter((f) => f !== 'microphone=(self)').every((f) => /^[a-z-]+=\(\)$/.test(f))).toBe(true);
    });

    it('sends the types browsers insist on', async () => {
      expect((await get('/')).headers['content-type']).toBe('text/html; charset=utf-8');
      expect((await get('/assets/index-abc123.js')).headers['content-type']).toBe('text/javascript; charset=utf-8');
      expect((await get('/manifest.webmanifest')).headers['content-type']).toBe('application/manifest+json');
      expect((await get('/THIRD-PARTY-NOTICES.txt')).headers['content-type']).toBe('text/plain; charset=utf-8');
      expect((await get('/icons/icon-192.webp')).headers['content-type']).toBe('image/webp');
    });

    it('caches hashed assets for good and revalidates the rest', async () => {
      expect((await get('/assets/index-abc123.js')).headers['cache-control']).toBe('public, max-age=31536000, immutable');
      for (const path of ['/', '/sw.js', '/manifest.webmanifest', '/app/settings']) {
        expect((await get(path)).headers['cache-control'], path).toBe('no-cache');
      }
      expect((await get('/assets/gone-000000.js')).headers['cache-control']).toBe('no-store');
    });

    it('answers 304 to a matching validator', async () => {
      const first = await get('/sw.js');
      const etag = first.headers.etag as string;
      expect(etag).toMatch(/^"[\w-]{22}"$/);
      expect(first.headers['content-length']).toBe(String(first.body.length));

      const same = await get('/sw.js', { headers: { 'if-none-match': etag } });
      expect(same.status).toBe(304);
      expect(same.body).toBe('');
      expect(same.headers.etag).toBe(etag);
      expect(same.headers['cache-control']).toBe('no-cache');
      expect((await get('/sw.js', { headers: { 'if-none-match': `"other", W/${etag}` } })).status).toBe(304);
      expect((await get('/sw.js', { headers: { 'if-none-match': '"other"' } })).status).toBe(200);
      // The validator follows the content, not the file's size or age.
      expect((await get('/manifest.webmanifest')).headers.etag).not.toBe(etag);
    });

    it('answers HEAD with headers only and refuses other methods', async () => {
      const head = await get('/sw.js', { method: 'HEAD' });
      expect(head.status).toBe(200);
      expect(head.headers['content-length']).toBe(String('self.skipWaiting();'.length));
      expect(head.body).toBe('');

      const post = await get('/', { method: 'POST' });
      expect(post.status).toBe(405);
      expect(post.headers.allow).toBe('GET, HEAD');
      expect(post.headers['content-security-policy']).toBeDefined();
    });
  });

  describe('app shell fallback', () => {
    it.each(['/', '/app/settings', '/welcome/', '/icons', '/icons/', '/dev', '/developer'])('serves the app for %s', async (path) => {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
      expect(res.headers['content-security-policy']).toBeDefined();
      expect(res.body).toBe(SHELL);
    });

    it.each([
      '/assets/index-old999.js',
      '/assets/missing',
      '/assets',
      '/assets/',
      '/ASSETS/missing',
      '/robots.txt',
      '/favicon.ico',
      '/icons/icon-512.webp',
      '/app/main.js.map',
      '/verify.php?x=1',
    ])('answers 404 for the missing file %s', async (path) => {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.body).toBe('Not found');
    });

    it('keeps hidden files to itself, even ones that exist', async () => {
      // A backslash separates path segments on Windows, so it must not hide a dot from the check.
      for (const path of ['/.env', '/.git/config', '/app/.htpasswd', '/.hidden/page', '/%5c.env', '/%5C.git%5Cconfig', '/assets%5c..%5c.env']) {
        const res = await get(path);
        expect(res.status, path).toBe(404);
        expect(res.body, path).toBe('Not found');
      }
      expect((await get('/.well-known/security.txt')).body).toBe('Contact: mailto:security@example.com');
    });

    it('writes the links it was started with into the pages, and nothing else', async () => {
      const links = { privacy: 'https://example.org/privacy?a=1&b="2"', terms: '', contact: 'mailto:hello@example.org' };
      const withLinks = createAppServer({ root: join(dir, 'dist'), links });
      try {
        const other = await listen(withLinks);
        const tag = `<meta name="${LINKS_META}" content="{&quot;privacy&quot;:&quot;https://example.org/privacy?a=1&amp;b=\\&quot;2\\&quot;&quot;,&quot;contact&quot;:&quot;mailto:hello@example.org&quot;}">`;
        for (const path of ['/', '/app/settings']) {
          const res = await get(path, { port: other });
          expect(res.body, path).toBe(SHELL.replace('</head>', `${tag}</head>`));
          expect(res.headers['content-length'], path).toBe(String(Buffer.byteLength(res.body)));
        }
        // What the attribute holds is the JSON the app parses.
        const content = /content="([^"]*)"/.exec(tag)![1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        expect(JSON.parse(content)).toEqual({ privacy: links.privacy, contact: links.contact });
        expect((await get('/sw.js', { port: other })).body).toBe('self.skipWaiting();');
        expect((await get('/', { port: other })).headers.etag).not.toBe((await get('/')).headers.etag);
      } finally {
        withLinks.close();
      }
      // Started without any, it serves the pages as they were built.
      expect((await get('/')).body).toBe(SHELL);
      expect(linksInjector({ privacy: '', terms: '', contact: '' })).toBeNull();
      expect(linksInjector(undefined)).toBeNull();
      expect(linksInjector({ terms: 'https://example.org/terms' })!(Buffer.from('<p>no head</p>')).toString()).toBe('<p>no head</p>');
    });

    it('says what is wrong when there is no build', async () => {
      const empty = createAppServer({ root: join(dir, 'no-such-dist') });
      try {
        const res = await get('/', { port: await listen(empty) });
        expect(res.status).toBe(404);
        expect(res.body).toContain('npm run build');
      } finally {
        empty.close();
      }
    });
  });

  describe('path traversal', () => {
    it.each([
      '/..%2fsecret.txt',
      '/..%2f..%2f..%2fsecret.txt',
      '/assets/..%2f..%2fsecret.txt',
      '/%2e%2e%2fsecret.txt',
      '/..%5csecret.txt',
      '/assets/..%5c..%5csecret.txt',
      '/../secret.txt',
      '/assets/../../secret.txt',
      '/%2e%2e/secret.txt',
      '/./../secret.txt',
      '//../secret.txt',
      '/assets/%00/../../secret.txt',
      '/secret.txt%00.html',
    ])('does not leave the web root for %s', async (path) => {
      const res = await get(path);
      expect([400, 403, 404]).toContain(res.status);
      expect(res.body).not.toContain('outside the web root');
    });

    it('refuses what it cannot decode or what points elsewhere', async () => {
      expect((await get('/..%2fsecret.txt')).status).toBe(403);
      expect((await get('/a%00b')).status).toBe(403);
      expect((await get('/%E0%A4%A')).status).toBe(400);
    });

    it('refuses symlinks inside the web root that point outside it', async () => {
      const root = join(dir, 'dist');
      expect(isInsideRoot(join(root, 'index.html'), root)).toBe(true);
      expect(isInsideRoot(join(dir, 'secret.txt'), root)).toBe(false);
      expect(isInsideRoot(`${root}-other`, root)).toBe(false);

      const tryLink = async (target: string, linkPath: string, type: 'file' | 'dir' | 'junction', requestPath: string) => {
        try {
          await symlink(target, linkPath, type);
        } catch (err) {
          // Windows sandboxes and unprivileged shells without Developer Mode reject symlink creation with EPERM.
          if ((err as NodeJS.ErrnoException)?.code === 'EPERM') return;
          throw err;
        }
        try {
          const res = await get(requestPath);
          expect(res.status).toBe(404);
          expect(res.body).not.toContain('outside the web root');
        } finally {
          await rm(linkPath, { force: true });
        }
      };
      await tryLink(dir, join(root, 'escape-dir'), process.platform === 'win32' ? 'junction' : 'dir', '/escape-dir/secret.txt');
      await tryLink(join(dir, 'secret.txt'), join(root, 'escape.txt'), 'file', '/escape.txt');
    });
  });

  describe('the cache of static files', () => {
    let reads: { mock: { calls: unknown[] }; mockRestore: () => void };
    let cached: Server;

    /** A server of its own over a new folder with these files, and a count of the files it reads. */
    async function serve(files: Record<string, string>, options: { cacheBytes?: number } = {}) {
      const root = await mkdtemp(join(dir, 'cache-'));
      for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
      const probe = await open(join(root, Object.keys(files)[0]));
      reads = vi.spyOn(Object.getPrototypeOf(probe) as FileHandle, 'readFile');
      await probe.close();
      cached = createAppServer({ root, ...options });
      const at = await listen(cached);
      return { root, fetch: (path: string) => get(path, { port: at }), count: () => reads.mock.calls.length };
    }
    afterEach(() => {
      reads.mockRestore();
      cached.closeAllConnections();
      cached.close();
    });

    it('reads a file once for every connection, also when they all ask at the same time', async () => {
      const { fetch, count } = await serve({ 'index.html': SHELL, 'app.js': 'x'.repeat(300_000) });
      const answers = await Promise.all(Array.from({ length: 25 }, () => fetch('/app.js')));
      for (const res of answers) {
        expect(res.status).toBe(200);
        expect(res.body).toHaveLength(300_000);
        expect(res.headers.etag).toBe(answers[0].headers.etag);
      }
      expect(count()).toBe(1);
      expect((await fetch('/app.js')).body).toHaveLength(300_000);
      expect(count()).toBe(1);
    });

    it('reads a changed file again, even one that kept its size and time, and forgets a removed one', async () => {
      const { root, fetch } = await serve({ 'index.html': SHELL, 'sw.js': 'version 1' });
      const first = await fetch('/sw.js');
      const file = join(root, 'sw.js');
      const before = await stat(file);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await writeFile(file, 'version 2');
      await utimes(file, before.atime, before.mtime);
      const second = await fetch('/sw.js');
      expect(second.body).toBe('version 2');
      expect(second.headers.etag).not.toBe(first.headers.etag);
      await writeFile(file, 'version 3, longer');
      expect((await fetch('/sw.js')).body).toBe('version 3, longer');
      await rm(file);
      expect((await fetch('/sw.js')).status).toBe(404);
    });

    it('keeps no more than it may, the files asked for last', async () => {
      const { fetch, count } = await serve({ 'a.txt': 'aaaaaa', 'b.txt': 'bbbbbb', 'c.txt': 'cccc', 'big.txt': 'x'.repeat(50) }, { cacheBytes: 10 });
      await fetch('/a.txt');
      await fetch('/c.txt');
      await fetch('/a.txt');
      expect(count()).toBe(2);
      // Larger than all the room there is: served, not kept, and nothing makes way for it.
      expect((await fetch('/big.txt')).body).toBe('x'.repeat(50));
      expect((await fetch('/big.txt')).body).toBe('x'.repeat(50));
      expect(count()).toBe(4);
      await fetch('/a.txt');
      await fetch('/c.txt');
      expect(count()).toBe(4);
      // a.txt was used longest ago, so it goes.
      await fetch('/b.txt');
      expect(count()).toBe(5);
      await fetch('/c.txt');
      expect(count()).toBe(5);
      expect((await fetch('/a.txt')).body).toBe('aaaaaa');
      expect(count()).toBe(6);
    });
  });

  describe('compression', () => {
    const bigText = (label: string, size = 2048) => `${label}: `.repeat(Math.ceil(size / (label.length + 2))).slice(0, size);

    async function serveFiles(files: Record<string, string | Buffer>, options: { cacheBytes?: number; headers?: Record<string, string>; links?: Record<string, string> } = {}) {
      const root = await mkdtemp(join(dir, 'compress-'));
      for (const [name, content] of Object.entries(files)) {
        const full = join(root, name);
        await mkdir(join(full, '..'), { recursive: true });
        await writeFile(full, content);
      }
      const s = createAppServer({ root, ...options });
      const at = await listen(s);
      return {
        root,
        port: at,
        fetch: (path: string, opts: { method?: string; headers?: Record<string, string> } = {}) => get(path, { ...opts, port: at }),
        close: () => {
          s.closeAllConnections();
          s.close();
        },
      };
    }

    it('compresses eligible static types and leaves small and binary files uncompressed', async () => {
      const extensions = ['.js', '.mjs', '.css', '.html', '.svg', '.json', '.map', '.webmanifest', '.txt', '.xml', '.ico'];
      const files: Record<string, string | Buffer> = {
        'small.js': 'x'.repeat(1023),
        'exact.js': 'x'.repeat(1024),
        'photo.png': Buffer.alloc(2048, 0x41),
        'icon.webp': Buffer.alloc(2048, 0x42),
        'font.woff2': Buffer.alloc(2048, 0x43),
        'font.woff': Buffer.alloc(2048, 0x44),
      };
      for (const ext of extensions) files[`sample${ext}`] = bigText(`sample${ext}`);

      const srv = await serveFiles(files);
      try {
        for (const ext of extensions) {
          const expected = Buffer.from(files[`sample${ext}`]);
          const br = await srv.fetch(`/sample${ext}`, { headers: { 'accept-encoding': 'br' } });
          expect(br.status, ext).toBe(200);
          expect(br.headers['content-encoding'], ext).toBe('br');
          expect(br.headers['content-length'], ext).toBe(String(br.raw.length));
          expect(zlib.brotliDecompressSync(br.raw), ext).toEqual(expected);

          const gz = await srv.fetch(`/sample${ext}`, { headers: { 'accept-encoding': 'gzip' } });
          expect(gz.status, ext).toBe(200);
          expect(gz.headers['content-encoding'], ext).toBe('gzip');
          expect(gz.headers['content-length'], ext).toBe(String(gz.raw.length));
          expect(zlib.gunzipSync(gz.raw), ext).toEqual(expected);
        }

        const exact = await srv.fetch('/exact.js', { headers: { 'accept-encoding': 'br' } });
        expect(exact.headers['content-encoding']).toBe('br');
        expect(zlib.brotliDecompressSync(exact.raw).toString()).toBe(files['exact.js']);

        const small = await srv.fetch('/small.js', { headers: { 'accept-encoding': 'br, gzip' } });
        expect(small.headers['content-encoding']).toBeUndefined();
        expect(small.body).toBe(files['small.js']);
        expect(small.headers.vary).toBe('Accept-Encoding');

        for (const name of ['photo.png', 'icon.webp', 'font.woff2', 'font.woff']) {
          const res = await srv.fetch(`/${name}`, { headers: { 'accept-encoding': 'br, gzip' } });
          expect(res.headers['content-encoding'], name).toBeUndefined();
          expect(res.headers.vary, name).toBeUndefined();
          expect(res.raw, name).toEqual(files[name]);
        }
      } finally {
        srv.close();
      }
    });

    it('negotiates coding from Accept-Encoding weights, exclusions, case and wildcards', async () => {
      const srv = await serveFiles({ 'app.js': bigText('negotiate') });
      try {
        const cases: Array<[string | undefined, string | undefined]> = [
          [undefined, undefined],
          ['', undefined],
          ['   ', undefined],
          ['gzip, br', 'br'],
          ['GZIP, BR', 'br'],
          ['br;q=0.5, gzip;q=0.9', 'gzip'],
          ['br;q=0.8, gzip;q=0.8', 'br'],
          ['br;q=0, gzip', 'gzip'],
          ['br;q=0, gzip;q=0', undefined],
          ['*', 'br'],
          ['br;q=0, *', 'gzip'],
          ['*;q=0', undefined],
          ['gzip;q=0.5, *;q=0.8', 'br'],
          ['br;q=0.5, *;q=0.8', 'gzip'],
          ['gzip;q=0.5, *;q=0', 'gzip'],
          ['br;q=0.000, gzip;q=0.001', 'gzip'],
          ['br;q=invalid, gzip', 'gzip'],
          ['deflate', undefined],
          ['identity;q=1, br;q=0.5, gzip;q=0.5', undefined],
        ];
        for (const [accept, expected] of cases) {
          const headers: Record<string, string> = accept === undefined ? {} : { 'accept-encoding': accept };
          const res = await srv.fetch('/app.js', { headers });
          expect(res.status, String(accept)).toBe(200);
          expect(res.headers['content-encoding'], String(accept)).toBe(expected);
        }
      } finally {
        srv.close();
      }
    });

    it('compresses asynchronously once per version, shares concurrent runs, and tunes options for assets', async () => {
      const srv = await serveFiles({
        'app.js': bigText('regular-file', 4096),
        'assets/chunk-abc123.js': bigText('asset-file', 4096),
      });
      const brSyncSpy = vi.spyOn(zlib, 'brotliCompressSync');
      const gzSyncSpy = vi.spyOn(zlib, 'gzipSync');
      const brSpy = vi.spyOn(zlib, 'brotliCompress');
      const gzSpy = vi.spyOn(zlib, 'gzip');
      try {
        const concurrent = await Promise.all(Array.from({ length: 8 }, () => srv.fetch('/app.js', { headers: { 'accept-encoding': 'br' } })));
        expect(brSpy).toHaveBeenCalledTimes(1);
        for (const res of concurrent) {
          expect(res.status).toBe(200);
          expect(res.headers['content-encoding']).toBe('br');
          expect(res.headers.etag).toBe(concurrent[0].headers.etag);
          expect(zlib.brotliDecompressSync(res.raw).toString()).toBe(bigText('regular-file', 4096));
        }
        const regularOpts = (brSpy.mock.calls[0] as unknown[])[1] as { params: Record<number, number> };
        expect(regularOpts.params[zlib.constants.BROTLI_PARAM_QUALITY]).toBe(5);
        expect(regularOpts.params[zlib.constants.BROTLI_PARAM_SIZE_HINT]).toBeUndefined();

        // Repeated request uses the cached compressed copy.
        await srv.fetch('/app.js', { headers: { 'accept-encoding': 'br' } });
        expect(brSpy).toHaveBeenCalledTimes(1);

        // Non-asset gzip uses level 6; asset brotli uses quality 9 + SIZE_HINT and asset gzip uses level 9.
        await srv.fetch('/app.js', { headers: { 'accept-encoding': 'gzip' } });
        expect(((gzSpy.mock.calls[0] as unknown[])[1] as { level: number }).level).toBe(6);

        await srv.fetch('/assets/chunk-abc123.js', { headers: { 'accept-encoding': 'br' } });
        const assetBrOpts = (brSpy.mock.calls[1] as unknown[])[1] as { params: Record<number, number> };
        expect(assetBrOpts.params[zlib.constants.BROTLI_PARAM_QUALITY]).toBe(9);
        expect(assetBrOpts.params[zlib.constants.BROTLI_PARAM_SIZE_HINT]).toBe(4096);

        await srv.fetch('/assets/chunk-abc123.js', { headers: { 'accept-encoding': 'gzip' } });
        expect(((gzSpy.mock.calls[1] as unknown[])[1] as { level: number }).level).toBe(9);

        // Updating the file creates a new version and re-compresses once.
        await new Promise((resolve) => setTimeout(resolve, 20));
        await writeFile(join(srv.root, 'app.js'), bigText('updated-file', 4096));
        const updated = await srv.fetch('/app.js', { headers: { 'accept-encoding': 'br' } });
        expect(brSpy).toHaveBeenCalledTimes(3);
        expect(zlib.brotliDecompressSync(updated.raw).toString()).toBe(bigText('updated-file', 4096));
        expect(updated.headers.etag).not.toBe(concurrent[0].headers.etag);

        expect(brSyncSpy).not.toHaveBeenCalled();
        expect(gzSyncSpy).not.toHaveBeenCalled();
      } finally {
        brSyncSpy.mockRestore();
        gzSyncSpy.mockRestore();
        brSpy.mockRestore();
        gzSpy.mockRestore();
        srv.close();
      }
    });

    it('counts compressed copies toward the cache limit and handles completions after eviction', async () => {
      const aBody = 'a'.repeat(1200);
      const bBody = 'b'.repeat(1200);
      const cBody = 'c'.repeat(1200);
      const dBody = 'd'.repeat(50);
      const srv = await serveFiles({ 'a.js': aBody, 'b.js': bBody, 'c.js': cBody, 'd.txt': dBody }, { cacheBytes: 1250 });
      const probe = await open(join(srv.root, 'a.js'));
      const reads = vi.spyOn(Object.getPrototypeOf(probe) as FileHandle, 'readFile');
      await probe.close();
      const brSpy = vi.spyOn(zlib, 'brotliCompress');
      try {
        // First file (1200 bytes) + its compressed copy (~30 bytes) fit in 1250 bytes.
        const a1 = await srv.fetch('/a.js', { headers: { 'accept-encoding': 'br' } });
        expect(a1.headers['content-encoding']).toBe('br');
        await srv.fetch('/a.js', { headers: { 'accept-encoding': 'br' } });
        expect(reads).toHaveBeenCalledTimes(1);
        expect(brSpy).toHaveBeenCalledTimes(1);

        // Second file evicts the first (releasing both its raw and compressed bytes).
        await srv.fetch('/b.js', { headers: { 'accept-encoding': 'br' } });
        expect(reads).toHaveBeenCalledTimes(2);
        expect(brSpy).toHaveBeenCalledTimes(2);

        await srv.fetch('/a.js', { headers: { 'accept-encoding': 'br' } });
        expect(reads).toHaveBeenCalledTimes(3);
        expect(brSpy).toHaveBeenCalledTimes(3);

        // When raw + compressed exceeds maxBytes, the entry is still served compressed without breaking the limit.
        brSpy.mockImplementationOnce(((_buf: Buffer, _opts: unknown, cb: (err: Error | null, out?: Buffer) => void) => {
          cb(null, Buffer.alloc(100, 0x61));
        }) as never);
        const oversized = await srv.fetch('/c.js', { headers: { 'accept-encoding': 'br' } });
        expect(oversized.status).toBe(200);
        expect(oversized.headers['content-encoding']).toBe('br');

        // Pause compression for c.js (returning a 100-byte compressed body), evict c.js with b.js (1200 bytes)
        // while compression is running, then finish: c.js goes out compressed, and b.js + d.txt (1200 + 50 = 1250)
        // both stay cached because c.js's stale compressed bytes were not counted.
        let finishC!: () => void;
        brSpy.mockImplementationOnce(((buf: Buffer, opts: zlib.BrotliOptions, cb: (err: Error | null, out?: Buffer) => void) => {
          finishC = () => {
            brSpy.mockRestore();
            zlib.brotliCompress(buf, opts, cb);
          };
        }) as never);

        const pendingC = srv.fetch('/c.js', { headers: { 'accept-encoding': 'br' } });
        await vi.waitFor(() => expect(finishC).toBeTypeOf('function'));
        await srv.fetch('/b.js', { headers: { 'accept-encoding': 'identity' } });
        finishC();
        const cRes = await pendingC;
        expect(cRes.status).toBe(200);
        expect(cRes.headers['content-encoding']).toBe('br');
        expect(zlib.brotliDecompressSync(cRes.raw).toString()).toBe(cBody);

        await srv.fetch('/d.txt');
        const readsAfterD = reads.mock.calls.length;
        await srv.fetch('/b.js', { headers: { 'accept-encoding': 'identity' } });
        await srv.fetch('/d.txt');
        expect(reads).toHaveBeenCalledTimes(readsAfterD);
      } finally {
        reads.mockRestore();
        brSpy.mockRestore();
        srv.close();
      }
    });

    it('sends raw when compressed output is not smaller or when compression fails', async () => {
      const text = bigText('fallback', 1500);
      const srv = await serveFiles({ 'not-smaller.js': text, 'fails.js': text });
      const brSpy = vi.spyOn(zlib, 'brotliCompress');
      try {
        // Equal or larger compressed output is discarded in favour of the raw file.
        brSpy.mockImplementationOnce(((_buf: Buffer, _opts: unknown, cb: (err: Error | null, out?: Buffer) => void) => {
          cb(null, Buffer.alloc(text.length, 0x7a));
        }) as never);
        const rawFallback = await srv.fetch('/not-smaller.js', { headers: { 'accept-encoding': 'br' } });
        expect(rawFallback.status).toBe(200);
        expect(rawFallback.headers['content-encoding']).toBeUndefined();
        expect(rawFallback.headers['content-length']).toBe(String(text.length));
        expect(rawFallback.headers.etag).toMatch(/^"[\w-]{22}"$/);
        expect(rawFallback.headers.vary).toBe('Accept-Encoding');
        expect(rawFallback.body).toBe(text);

        // Compression failure falls back to the raw file and never sends an error.
        brSpy.mockImplementationOnce(((_buf: Buffer, _opts: unknown, cb: (err: Error | null) => void) => {
          cb(new Error('zlib failed'));
        }) as never);
        const errorFallback = await srv.fetch('/fails.js', { headers: { 'accept-encoding': 'br' } });
        expect(errorFallback.status).toBe(200);
        expect(errorFallback.headers['content-encoding']).toBeUndefined();
        expect(errorFallback.headers['content-length']).toBe(String(text.length));
        expect(errorFallback.headers.etag).toMatch(/^"[\w-]{22}"$/);
        expect(errorFallback.headers.vary).toBe('Accept-Encoding');
        expect(errorFallback.body).toBe(text);
      } finally {
        brSpy.mockRestore();
        srv.close();
      }
    });

    it('sets and appends Vary: Accept-Encoding without overwriting existing Vary values', async () => {
      const files = { 'app.js': bigText('vary'), 'icon.webp': Buffer.alloc(2048, 0x45) };
      const withOrigin = await serveFiles(files, { headers: { ...securityHeaders(), Vary: 'Origin' } });
      const withBoth = await serveFiles(files, { headers: { ...securityHeaders(), vary: 'Origin, Accept-Encoding' } });
      try {
        expect((await withOrigin.fetch('/app.js', { headers: { 'accept-encoding': 'br' } })).headers.vary).toBe('Origin, Accept-Encoding');
        const raw = await withOrigin.fetch('/app.js');
        expect(raw.headers.vary).toBe('Origin, Accept-Encoding');
        expect((await withOrigin.fetch('/app.js', { headers: { 'if-none-match': raw.headers.etag as string } })).headers.vary).toBe('Origin, Accept-Encoding');
        expect((await withOrigin.fetch('/icon.webp', { headers: { 'accept-encoding': 'br' } })).headers.vary).toBe('Origin');

        expect((await withBoth.fetch('/app.js', { headers: { 'accept-encoding': 'gzip' } })).headers.vary).toBe('Origin, Accept-Encoding');
      } finally {
        withOrigin.close();
        withBoth.close();
      }
    });

    it('uses per-coding ETags, answers 304 only for the coding it would send, and handles HEAD', async () => {
      const body = bigText('etag-test', 2048);
      const srv = await serveFiles({ 'app.js': body });
      try {
        const rawRes = await srv.fetch('/app.js');
        const brRes = await srv.fetch('/app.js', { headers: { 'accept-encoding': 'br' } });
        const gzRes = await srv.fetch('/app.js', { headers: { 'accept-encoding': 'gzip' } });

        const rawTag = rawRes.headers.etag as string;
        const brTag = brRes.headers.etag as string;
        const gzTag = gzRes.headers.etag as string;
        expect(rawTag).toMatch(/^"[\w-]{22}"$/);
        expect(brTag).toBe(`${rawTag.slice(0, -1)}-br"`);
        expect(gzTag).toBe(`${rawTag.slice(0, -1)}-gz"`);

        for (const inm of [brTag, `W/${brTag}`, `${gzTag}, ${brTag}`]) {
          const notModified = await srv.fetch('/app.js', { headers: { 'accept-encoding': 'br', 'if-none-match': inm } });
          expect(notModified.status, inm).toBe(304);
          expect(notModified.headers.etag, inm).toBe(brTag);
          expect(notModified.headers.vary, inm).toBe('Accept-Encoding');
          expect(notModified.raw.length, inm).toBe(0);
        }

        // Another coding's copy is other bytes: sent anew, as this coding.
        for (const inm of [gzTag, rawTag, `W/${rawTag}`]) {
          const mismatch = await srv.fetch('/app.js', { headers: { 'accept-encoding': 'br', 'if-none-match': inm } });
          expect(mismatch.status, inm).toBe(200);
          expect(mismatch.headers.etag, inm).toBe(brTag);
        }

        // HEAD matches GET headers without a body.
        const headBr = await srv.fetch('/app.js', { method: 'HEAD', headers: { 'accept-encoding': 'br' } });
        expect(headBr.status).toBe(200);
        expect(headBr.headers['content-encoding']).toBe('br');
        expect(headBr.headers['content-length']).toBe(brRes.headers['content-length']);
        expect(headBr.headers.etag).toBe(brTag);
        expect(headBr.headers.vary).toBe('Accept-Encoding');
        expect(headBr.headers['content-type']).toBe(brRes.headers['content-type']);
        expect(headBr.raw.length).toBe(0);
      } finally {
        srv.close();
      }
    });

    it('compresses HTML pages after link injection', async () => {
      const padding = `<!-- ${'p'.repeat(960)} -->`;
      const html = `<!doctype html><html><head><title>Daybook</title>${padding}</head><body><div id="root"></div></body></html>`;
      const links = { privacy: 'https://example.org/privacy', terms: '', contact: 'mailto:hello@example.org' };
      const plain = await serveFiles({ 'index.html': html });
      const withLinks = await serveFiles({ 'index.html': html }, { links });
      try {
        for (const path of ['/', '/app/settings']) {
          const br = await withLinks.fetch(path, { headers: { 'accept-encoding': 'br' } });
          expect(br.status, path).toBe(200);
          expect(br.headers['content-encoding'], path).toBe('br');
          expect(br.headers.etag, path).toMatch(/^"[\w-]{22}-br"$/);
          const text = zlib.brotliDecompressSync(br.raw).toString();
          expect(text, path).toContain(`<meta name="${LINKS_META}"`);
          expect(text, path).toContain('https://example.org/privacy');

          const plainBr = await plain.fetch(path, { headers: { 'accept-encoding': 'br' } });
          expect(br.headers.etag, path).not.toBe(plainBr.headers.etag);
        }
      } finally {
        plain.close();
        withLinks.close();
      }
    });

    it('never compresses answers from the sign-in API or the DAV proxy', async () => {
      const payload = JSON.stringify({ ok: true, padding: 'x'.repeat(2048) });
      const apiServer = createAppServer({
        root: join(dir, 'dist'),
        daybook: {
          handleApi: async (req: IncomingMessage, res: ServerResponse) => {
            if (!req.url?.startsWith('/api/daybook/')) return false;
            res.setHeader('content-type', 'application/json');
            res.end(payload);
            return true;
          },
          guardProxy: async (req: IncomingMessage, res: ServerResponse, next: (req: IncomingMessage, res: ServerResponse) => unknown) => next(req, res),
        } as never,
        proxy: async (req, res) => {
          if (req.url !== '/dav-proxy') return false;
          res.setHeader('content-type', 'application/xml');
          res.end(`<multistatus>${'x'.repeat(2048)}</multistatus>`);
          return true;
        },
      });
      try {
        const at = await listen(apiServer);
        const apiRes = await get('/api/daybook/session', { port: at, headers: { 'accept-encoding': 'br, gzip' } });
        expect(apiRes.status).toBe(200);
        expect(apiRes.headers['content-encoding']).toBeUndefined();
        expect(apiRes.body).toBe(payload);

        const proxyRes = await get('/dav-proxy', { method: 'PROPFIND', port: at, headers: { 'accept-encoding': 'br, gzip' } });
        expect(proxyRes.status).toBe(200);
        expect(proxyRes.headers['content-encoding']).toBeUndefined();
        expect(proxyRes.body).toBe(`<multistatus>${'x'.repeat(2048)}</multistatus>`);
      } finally {
        apiServer.closeAllConnections();
        apiServer.close();
      }
    });
  });

  describe('routing', () => {
    it('hands /dav-proxy to the proxy and nothing else', async () => {
      const calls: string[] = [];
      const routed = createAppServer({
        root: join(dir, 'dist'),
        proxy: async (req, res) => {
          if (req.url !== '/dav-proxy') return false;
          calls.push(req.method ?? '');
          res.end('proxied');
          return true;
        },
      });
      try {
        const routedPort = await listen(routed);
        expect((await get('/dav-proxy', { method: 'PROPFIND', port: routedPort })).body).toBe('proxied');
        expect((await get('/', { port: routedPort })).body).toBe(SHELL);
        expect(calls).toEqual(['PROPFIND']);
      } finally {
        routed.close();
      }
    });

    it('answers proxy requests itself when nothing replaces the proxy', async () => {
      const print = vi.spyOn(console, 'log').mockImplementation(() => {});
      process.env.CALENDAR_PROXY_LOG = 'false';
      try {
        const res = await get('/dav-proxy', { method: 'PROPFIND' });
        expect(res.status).toBe(400);
        expect(res.headers['x-dav-proxy-error']).toBe('1');
        expect(print).not.toHaveBeenCalled();
        // The switch is read per request.
        delete process.env.CALENDAR_PROXY_LOG;
        await get('/dav-proxy', { method: 'PROPFIND' });
        expect(print).toHaveBeenCalledTimes(1);
        expect(print).toHaveBeenCalledWith(expect.stringMatching(/^dav-proxy client=127\.0\.0\.1 method=PROPFIND host=- status=400 ms=\d+$/));
      } finally {
        delete process.env.CALENDAR_PROXY_LOG;
        print.mockRestore();
      }
    });

    it('turns a crash into a 500 instead of taking the server down', async () => {
      const broken = createAppServer({
        root: join(dir, 'dist'),
        proxy: async () => {
          throw new Error('boom');
        },
      });
      const errors: unknown[] = [];
      const original = console.error;
      console.error = (...args: unknown[]) => errors.push(args);
      try {
        const brokenPort = await listen(broken);
        expect((await get('/', { port: brokenPort })).status).toBe(500);
        expect((await get('/', { port: brokenPort })).status).toBe(500);
        expect(errors).toHaveLength(2);
      } finally {
        console.error = original;
        broken.close();
      }
    });
  });
});

describe('stopping', () => {
  /** A server whose proxy answers each request only when the test says so. */
  async function holdingServer() {
    const pending: (() => void)[] = [];
    const proxy = async (_req: unknown, res: { end: (body: string) => void }) => {
      await new Promise<void>((resolve) => pending.push(resolve));
      res.end('done');
      return true;
    };
    const server = createAppServer({ root: tmpdir(), proxy: proxy as never });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    const send = (method: string) =>
      new Promise<number>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path: '/dav-proxy', method }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        });
        req.on('error', reject);
        req.end();
      });
    return { server, pending, send };
  }

  it('lets a DAV write in flight finish before it lets the process go', async () => {
    const { server, pending, send } = await holdingServer();
    const write = send('PUT');
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    let stopped = false;
    const stop = stopGracefully(server, { graceMs: 20, writeGraceMs: 5000 }).then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(stopped).toBe(false);
    pending[0]();
    expect(await write).toBe(200);
    await stop;
    expect(server.listening).toBe(false);
  });

  it('does not wait long for reads, nor forever for a write', async () => {
    for (const [method, options] of [
      ['PROPFIND', { graceMs: 20, writeGraceMs: 5000 }],
      ['PUT', { graceMs: 20, writeGraceMs: 120 }],
    ] as const) {
      const { server, pending, send } = await holdingServer();
      send(method).catch(() => {});
      await vi.waitFor(() => expect(pending).toHaveLength(1));
      const started = Date.now();
      await stopGracefully(server, options);
      expect(Date.now() - started, method).toBeLessThan(1500);
      server.closeAllConnections();
    }
  });
});

describe('deployment kit', () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

  /** Every environment variable the server's modules read, however they read it. */
  function serverVariables(): string[] {
    const names = new Set<string>();
    const files = [
      ...readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.mjs')),
      // Daybook's sign-in reads its own settings.
      ...readdirSync(new URL('./daybook/', import.meta.url))
        .filter((f) => f.endsWith('.mjs'))
        .map((f) => `daybook/${f}`),
    ];
    for (const file of files) {
      // Comments name variables too, and examples of them.
      const code = read(`server/${file}`)
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*)/.test(line))
        .join('\n');
      for (const m of code.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
      for (const m of code.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
      for (const m of code.matchAll(/['"`]((?:CALENDAR|VITE|DAYBOOK)_[A-Z0-9_]+)['"`]/g)) names.add(m[1]);
    }
    return [...names].sort();
  }

  it('finds what the server reads', () => {
    expect(serverVariables()).toEqual(expect.arrayContaining(['PORT', 'HOST', 'CALENDAR_TRUST_PROXY', 'CALENDAR_PROXY_ALLOW', 'CALENDAR_HSTS', 'VITE_APP_URL']));
  });

  it('documents every variable in the example environment and in the README', () => {
    const example = read('deploy/calendar.env.example');
    // The variables are documented in docs/configuration.md (the README links to it).
    const readme = [...read('README.md').split('\n'), ...read('docs/configuration.md').split('\n')];
    /** Named whole, or on a row that names a sibling and adds this one's ending: "`CALENDAR_PROXY_RATE` / `_BURST`". */
    const documented = (name: string) =>
      readme.some(
        (line) =>
          line.includes(`\`${name}\``) ||
          [...name.matchAll(/_/g)].some(({ index }) => index > 0 && line.includes(`\`${name.slice(0, index)}_`) && line.includes(`\`${name.slice(index)}\``)),
      );
    for (const name of serverVariables()) {
      expect(example, name).toMatch(new RegExp(`^(# )?${name}=`, 'm'));
      expect(documented(name), name).toBe(true);
    }
    expect(documented('CALENDAR_NO_SUCH_SETTING')).toBe(false);
  });

  it('stops within the grace the compose file gives it', () => {
    expect(STOP_GRACE.writeGraceMs).toBeLessThanOrEqual(10_000);
    expect(STOP_GRACE.writeGraceMs).toBeLessThan(15_000 - 2000);
    expect(STOP_GRACE.graceMs).toBeLessThanOrEqual(STOP_GRACE.writeGraceMs);
    expect(read('docker-compose.yml')).toMatch(/^\s+stop_grace_period: 15s$/m);
  });

  it('listens behind the reverse proxy only, which hands it the client address', () => {
    const example = read('deploy/calendar.env.example');
    expect(example).toMatch(/^HOST=127\.0\.0\.1$/m);
    expect(example).toMatch(/^CALENDAR_TRUST_PROXY=1$/m);
  });

  describe('the Docker files that ship', () => {
    const compose = read('docker/docker-compose.yml');
    const example = read('docker/example.env');

    it('lets the proxy reach Fastmail contacts as well as calendars', () => {
      for (const text of [compose, example, read('docker-compose.yml')]) {
        const line = text.split('\n').find((l) => /CALENDAR_PROXY_ALLOW[:=]/.test(l) && !/^\s*#/.test(l));
        expect(line).toContain('caldav.fastmail.com');
        expect(line).toContain('carddav.fastmail.com');
      }
    });

    it('checks health on the port the server listens on, and can be told the trusted proxies', () => {
      expect(compose).toContain('127.0.0.1:$${PORT:-8787}');
      expect(compose).toMatch(/^\s+CALENDAR_TRUSTED_PROXIES: \$\{CALENDAR_TRUSTED_PROXIES:-\}$/m);
      expect(example).toMatch(/^CALENDAR_TRUSTED_PROXIES=/m);
      expect(compose).toMatch(/^\s+stop_grace_period: 15s$/m);
    });

    it('runs the release named in .env, the current one in the example, and never a floating tag by default', () => {
      const image = compose.split('\n').find((l) => /^\s+image: /.test(l));
      // ${VAR:?message}: compose refuses to start without it, rather than falling back to "release".
      expect(image).toMatch(/^\s+image: ghcr\.io\/ncbudd\/daybook:\$\{DAYBOOK_VERSION:\?[^}]+\}$/);
      const { version } = JSON.parse(read('package.json')) as { version: string };
      expect(example).toMatch(new RegExp(`^DAYBOOK_VERSION=v${version.replace(/\./g, '\\.')}$`, 'm'));
    });

    it('can take the Fastmail app password from a Docker secret instead of the environment', () => {
      expect(compose).toMatch(/^\s+# DAYBOOK_FASTMAIL_APP_PASSWORD_FILE: \/run\/secrets\/fastmail_app_password$/m);
      expect(compose).toMatch(/^# {3}fastmail_app_password:\n# {5}file: \.\/fastmail_app_password\.txt$/m);
      expect(compose).toMatch(/^\s+# {3}- fastmail_app_password$/m);
    });

    it('hands the sealing key from .env to the container, and a blank host list as blank', () => {
      expect(compose).toMatch(/^\s+DAYBOOK_ENCRYPTION_KEY: \$\{DAYBOOK_ENCRYPTION_KEY:-\}$/m);
      expect(compose).toMatch(/^\s+DAYBOOK_ENCRYPTION_KEY_FILE: \$\{DAYBOOK_ENCRYPTION_KEY_FILE:-\}$/m);
      expect(example).toMatch(/^# DAYBOOK_ENCRYPTION_KEY=$/m);
      // "-", not ":-": compose then falls back only when the variable is not set at all.
      expect(compose).toMatch(/^\s+CALENDAR_PROXY_ALLOW: \$\{CALENDAR_PROXY_ALLOW-caldav\.fastmail\.com,carddav\.fastmail\.com\}$/m);
    });

    it('names no release before 1.0.29 where somebody may pick one to go back to', () => {
      // 1.0.28 and older rewrite auth.json without renewing its integrity check, which newer versions then refuse.
      for (const file of ['docker/docker-compose.yml', 'docker/example.env']) {
        for (const [, patch] of read(file).matchAll(/v1\.0\.(\d+)/g)) expect(Number(patch), file).toBeGreaterThanOrEqual(29);
      }
      expect(read('docs/RELEASING.md')).toMatch(/Never go back past `?v1\.0\.29/);
      expect(read('docs/install.md')).toMatch(/not to a version older than `?v1\.0\.29/);
    });

    it('rolls back with the content type and cache control the publish script sets', () => {
      const doc = read('docs/RELEASING.md');
      expect(doc).toMatch(/r2 object put airwave-updates\/daybook\/latest\.json[^\n]*--content-type application\/json --cache-control no-cache/);
      expect(read('scripts/daybook-publish.mjs')).toContain('--content-type application/json --cache-control no-cache');
    });
  });

  describe('the release workflow', () => {
    const workflow = read('.github/workflows/release.yml');

    it('pins every action to a commit', () => {
      const uses = [...workflow.matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map((m) => m[1]);
      expect(uses.length).toBeGreaterThan(0);
      for (const action of uses) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    });

    it('may write packages in its two jobs and nothing else, and only builds release tags', () => {
      expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
      expect(workflow.match(/^ {4}permissions:\n {6}contents: read\n {6}packages: write$/gm)).toHaveLength(2);
      expect(workflow.match(/: write$/gm)).toHaveLength(2);
      expect(workflow).toContain("tags: ['v*.*.*']");
      expect(workflow).toContain('persist-credentials: false');
    });

    /** The workflow without its comments, which may name what it does not do. */
    const steps = workflow
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');

    it('checks the tag pattern before anything is checked out, and publishes only tags on main', () => {
      const pattern = steps.indexOf('[[ "$TAG" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]');
      const checkout = steps.indexOf('uses: actions/checkout@');
      expect(pattern).toBeGreaterThan(0);
      expect(pattern).toBeLessThan(checkout);
      // The whole history, so the tag can be compared with main and with the other tags.
      expect(steps.slice(checkout)).toMatch(/^\s+fetch-depth: 0$/m);
      expect(steps).toContain('git merge-base --is-ancestor "refs/tags/$TAG" refs/remotes/origin/main');
    });

    const [build, floating] = steps.split(/^ {2}floating:$/m);

    it('pushes only vX.Y.Z with the build', () => {
      const tags = [...steps.matchAll(/^\s+type=(.+)$/gm)].map((m) => m[1]);
      expect(tags).toEqual(['semver,pattern=v{{version}},value=${{ env.TAG }}']);
      expect(build).not.toMatch(/imagetools create|newest/);
    });

    it('moves release, latest and X.Y one run at a time, after the build, with the tags fetched again', () => {
      expect(floating).toMatch(/^ {4}needs: image$/m);
      // One group for every release, and each waits its turn: neither stopped nor replaced by a later one.
      expect(floating).toMatch(/^ {4}concurrency:\n {6}group: floating-tags\n {6}queue: max$/m);
      const checkout = floating.indexOf('uses: actions/checkout@');
      expect(checkout).toBeGreaterThan(0);
      expect(floating.slice(checkout)).toMatch(/^\s+fetch-depth: 0$/m);
      expect(floating.indexOf('newest=$(releases')).toBeGreaterThan(checkout);
      // The very image that was pushed, by its digest: every platform and the attestations stay with it.
      expect(build).toContain('digest: ${{ steps.build.outputs.digest }}');
      expect(floating).toContain('DIGEST: ${{ needs.image.outputs.digest }}');
      expect(floating).toContain('docker buildx imagetools create "${args[@]}" "$IMAGE@$DIGEST"');
    });

    it('moves release, latest and X.Y only to the newest release, unless a rollback is asked for', () => {
      // metadata-action would otherwise add "latest" by itself for any pushed semver tag.
      expect(steps).toMatch(/flavor: \|\n\s+latest=false\n/);
      // The newest vX.Y.Z tag on main decides (a stray higher tag elsewhere must not freeze them);
      // a rollback is a box to tick on a manual run, off by default.
      expect(steps).toContain("git tag --list \"$1\" --merged refs/remotes/origin/main | grep -E '^v[0-9]+\\.[0-9]+\\.[0-9]+$' | sort -V | tail -n 1");
      expect(steps).toContain('if [ "$TAG" = "$newest" ] || [ "$ROLLBACK" = true ]; then names="release latest $line"');
      expect(steps).toContain('elif [ "$TAG" = "$newest_in_line" ]; then names="$line"; fi');
      expect(steps).toContain("ROLLBACK: ${{ github.event_name == 'workflow_dispatch' && inputs.rollback }}");
      expect(steps).toMatch(/rollback:\n(\s+\w+: .+\n)*?\s+type: boolean\n\s+default: false/);
    });
  });

  describe('the test workflow', () => {
    const workflow = read('.github/workflows/test.yml');
    /** The workflow without its comments, which may say what it does not do. */
    const steps = workflow
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');

    it('only runs the tests: no secrets, nothing deployed or published, no write access', () => {
      expect(steps).not.toMatch(/secrets\.|deploy|publish|release|upload-artifact|ssh /i);
      expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
      for (const step of ['npm run typecheck', 'npx vitest run', 'node scripts/third-party-notices.mjs --check', 'npm run build', './gradlew --no-daemon testDebugUnitTest']) expect(workflow).toContain(step);
    });

    it('runs no install script', () => {
      const installs = [...workflow.matchAll(/npm ci[^\n]*/g)].map((m) => m[0]);
      expect(installs.length).toBeGreaterThanOrEqual(2);
      for (const install of installs) expect(install).toContain('--ignore-scripts');
    });

  });

  it('pins every action of the test workflow to a commit', () => {
    const uses = [...read('.github/workflows/test.yml').matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map((m) => m[1]).filter((u) => !u.startsWith('./'));
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });
});
