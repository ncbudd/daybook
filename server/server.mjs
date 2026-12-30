// Production server: serves the built SPA from ./dist and the DAV proxy.
// Zero dependencies so it runs anywhere Node 20+ is available.
//
// Run it (`node server/server.mjs`, PORT and HOST from the environment) or
// import it: nothing listens until the file is the entry point.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { createDaybook } from './daybook/daybook.mjs';
import { handleDavProxy, proxyNotices } from './davProxy.mjs';
import { resolveLinks } from './publicConfig.mjs';
import { securityHeaders } from './securityHeaders.mjs';

const DIST = resolve(fileURLToPath(new URL('..', import.meta.url)), 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

export function isInsideRoot(target, root) {
  const a = process.platform === 'win32' ? target.toLowerCase() : target;
  const b = process.platform === 'win32' ? root.toLowerCase() : root;
  const prefix = b.endsWith(sep) ? b : b + sep;
  return a === b || a.startsWith(prefix);
}

/**
 * Opens `path` if it is a regular file within `realRoot`: `{ handle, path, stat }` with
 * its real path. Symlinks escaping `realRoot`, directories, devices and missing files give null.
 */
async function openFile(path, realRoot) {
  if (!realRoot) return null;
  let handle;
  try {
    const resolved = await realpath(path);
    if (!isInsideRoot(resolved, realRoot)) return null;
    handle = await open(resolved, 'r');
    const stat = await handle.stat();
    if (stat.isFile()) return { handle, path: resolved, stat };
  } catch {
    /* missing or unreadable */
  }
  await handle?.close();
  return null;
}

const brotliAsync = promisify((buf, options, cb) => zlib.brotliCompress(buf, options, cb));
const gzipAsync = promisify((buf, options, cb) => zlib.gzip(buf, options, cb));

const COMPRESSIBLE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.html',
  '.svg',
  '.json',
  '.map',
  '.webmanifest',
  '.txt',
  '.xml',
  '.ico',
]);
const MIN_COMPRESS_BYTES = 1024;
const ETAG_SUFFIX = { br: '-br', gzip: '-gz' };

function matchesEtag(header, etag) {
  if (typeof header !== 'string') return false;
  return header.split(',').some((raw) => {
    const tag = raw.trim();
    return tag === '*' || tag.replace(/^W\//, '') === etag;
  });
}

function appendVary(res, token) {
  const current = res.getHeader('vary');
  if (current === undefined || current === '') {
    res.setHeader('vary', token);
    return;
  }
  const list = (Array.isArray(current) ? current.join(',') : String(current))
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (!list.some((v) => v.toLowerCase() === token.toLowerCase())) list.push(token);
  res.setHeader('vary', list.join(', '));
}

/**
 * Picks `'br'`, `'gzip'`, or `'identity'` from Accept-Encoding: tokens are
 * case-insensitive, q-values are honoured, q=0 excludes a coding, `*` counts
 * for codings not named, and `br` wins over `gzip` when their q matches.
 */
function negotiateEncoding(header) {
  if (Array.isArray(header)) header = header.join(',');
  if (typeof header !== 'string' || !header.trim()) return 'identity';

  const qValues = new Map();
  for (const part of header.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [rawToken, ...params] = trimmed.split(';');
    const token = rawToken.trim().toLowerCase();
    if (!token) continue;

    let q = 1;
    let valid = true;
    for (const param of params) {
      const eq = param.indexOf('=');
      if (eq < 0) continue;
      if (param.slice(0, eq).trim().toLowerCase() !== 'q') continue;
      const val = param.slice(eq + 1).trim();
      if (!/^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(val)) {
        valid = false;
        break;
      }
      q = Number(val);
    }
    if (!valid) continue;
    if (!qValues.has(token) || q > qValues.get(token)) qValues.set(token, q);
  }

  const wildcard = qValues.get('*') ?? 0;
  const brQ = qValues.has('br') ? qValues.get('br') : wildcard;
  const gzipQ = qValues.has('gzip') ? qValues.get('gzip') : wildcard;
  const identityQ = qValues.has('identity') ? qValues.get('identity') : wildcard;

  if (brQ <= 0 && gzipQ <= 0) return 'identity';
  if (identityQ > brQ && identityQ > gzipQ) return 'identity';
  return brQ >= gzipQ ? 'br' : 'gzip';
}

function compressBuffer(data, coding, isAsset) {
  if (coding === 'br') {
    const params = {
      [zlib.constants.BROTLI_PARAM_QUALITY]: isAsset ? 9 : 5,
      // Assets are hashed and immutable, so the extra hint and quality pay off across visits.
      ...(isAsset ? { [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } : {}),
    };
    return brotliAsync(data, { params });
  }
  return gzipAsync(data, { level: isAsset ? 9 : 6 });
}

function sendPlain(res, status, text = '') {
  res.statusCode = status;
  res.setHeader('cache-control', 'no-store');
  if (text) res.setHeader('content-type', 'text/plain; charset=utf-8');
  res.end(text);
}

/** The meta tag the app reads the server's links from (src/lib/links.ts). */
export const LINKS_META = 'calendar-links';

const escapeAttribute = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The links the app shows (privacy policy, terms, contact) as the server was
 * started with them, written into every HTML page it serves: a ready-made
 * image is built without any, and its operator sets them when it starts. A
 * link set here wins over the one the bundle was built with; null when none
 * is set, which leaves the pages as they were built.
 */
export function linksInjector(links) {
  const set = Object.fromEntries(Object.entries(links ?? {}).filter(([, value]) => typeof value === 'string' && value));
  if (!Object.keys(set).length) return null;
  const tag = Buffer.from(`<meta name="${LINKS_META}" content="${escapeAttribute(JSON.stringify(set))}">`);
  return (html) => {
    const end = html.indexOf('</head>');
    return end < 0 ? html : Buffer.concat([html.subarray(0, end), tag, html.subarray(end)]);
  };
}

/** What the cache of static files may hold in all; a build is about 4 MB. */
const STATIC_CACHE_BYTES = 64 * 1024 * 1024;

/**
 * The contents of the static files, their validators and their compressed copies,
 * one entry for all connections: with a copy per request, readers that stall
 * halfway would fill the memory. `load(file, options)` takes what openFile gave,
 * so every check of the path has been made for this very request, and closes
 * its handle. A file is read again once its inode, times or size changed (the
 * change time too: a rebuilt file often keeps its size and modification time).
 * Compressed copies are built asynchronously on first demand and shared across
 * concurrent requests. Beyond `maxBytes` the entries asked for longest ago are
 * dropped; a larger one is never kept.
 */
function createFileCache(maxBytes) {
  /** key -> { stamp, raw, variants, bytes }, the ones used last at the end; `bytes` is 0 until the file is read. */
  const entries = new Map();
  let total = 0;
  const drop = (key, entry) => {
    if (entries.get(key) !== entry) return;
    entries.delete(key);
    total -= entry.bytes;
  };
  const evict = (keep) => {
    for (const [oldKey, old] of entries) {
      if (total <= maxBytes) break;
      if (old !== keep && old.bytes) drop(oldKey, old);
    }
  };

  async function read(handle, inject) {
    let data;
    try {
      data = await handle.readFile();
    } finally {
      await handle.close();
    }
    if (inject) data = inject(data);
    // A digest rather than size and time: rebuilt files often keep both.
    return { data, etag: `"${createHash('sha256').update(data).digest('base64url').slice(0, 22)}"` };
  }

  function getVariant(key, entry, raw, coding, isAsset) {
    if (!entry.variants[coding]) {
      entry.variants[coding] = (async () => {
        let compressed;
        try {
          compressed = await compressBuffer(raw.data, coding, isAsset);
        } catch {
          // Never fail a request if compression errors; clear so a transient failure can recover.
          delete entry.variants[coding];
          return null;
        }
        if (compressed.length >= raw.data.length) return null;
        // Only count the compressed copy if this entry is still cached; an evicted entry still serves its requester.
        if (entries.get(key) === entry) {
          if (entry.bytes + compressed.length > maxBytes) {
            drop(key, entry);
          } else {
            entry.bytes += compressed.length;
            total += compressed.length;
            evict(entry);
          }
        }
        return {
          data: compressed,
          etag: `${raw.etag.slice(0, -1)}${ETAG_SUFFIX[coding]}"`,
          encoding: coding,
        };
      })();
    }
    return entry.variants[coding];
  }

  return async function load({ handle, path, stat }, { inject = null, compressible = false, coding = 'identity', isAsset = false } = {}) {
    const key = inject ? `${path}\0injected` : path;
    const stamp = `${stat.dev}:${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
    let entry = entries.get(key);
    if (entry?.stamp === stamp) {
      entries.delete(key);
      entries.set(key, entry);
      await handle.close();
    } else {
      if (entry) drop(key, entry);
      const created = { stamp, bytes: 0, variants: {}, raw: null };
      created.raw = (async () => {
        try {
          const content = await read(handle, inject);
          if (content.data.length > maxBytes) {
            drop(key, created);
          } else if (entries.get(key) === created) {
            created.bytes = content.data.length;
            total += content.data.length;
            evict(created);
          }
          return content;
        } catch (err) {
          drop(key, created);
          throw err;
        }
      })();
      entries.set(key, created);
      entry = created;
    }

    const raw = await entry.raw;
    if (compressible && coding !== 'identity' && raw.data.length >= MIN_COMPRESS_BYTES) {
      const variant = await getVariant(key, entry, raw, coding, isAsset);
      if (variant) return variant;
    }
    return { data: raw.data, etag: raw.etag, encoding: null };
  };
}

async function serveStatic(req, res, root, realRoot, headers, inject, load) {
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('allow', 'GET, HEAD');
    return sendPlain(res, 405);
  }
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  } catch {
    return sendPlain(res, 400);
  }
  let file = normalize(join(root, urlPath));
  if (urlPath.includes('\0') || (file !== root && !file.startsWith(root + sep))) return sendPlain(res, 403);
  // Windows reads a backslash as a separator too, which would slip a hidden
  // segment (/%5c.env) past the check below; nothing the build emits has one.
  if (urlPath.includes('\\')) return sendPlain(res, 404, 'Not found');

  const segments = urlPath.split('/');
  // Nothing the build emits starts with a dot, so such a path is a probe
  // (/.env, /.git/config) - except the directory reserved for site metadata.
  const hidden = segments.some((s) => s.startsWith('.') && s !== '.well-known');
  let opened = hidden ? null : await openFile(file, realRoot);
  if (!opened && !hidden) {
    file = join(file, 'index.html');
    opened = await openFile(file, realRoot);
  }
  if (!opened) {
    // The app shell answers every path the client-side app may own (/app/...).
    // Anything that names a file must exist: a missing chunk that
    // came back as HTML would be cached and executed as if it were the chunk.
    const appPath = !hidden && !/^\/assets(\/|$)/i.test(urlPath) && !segments.at(-1).includes('.');
    if (!appPath) return sendPlain(res, 404, 'Not found');
    file = join(root, 'index.html');
    opened = await openFile(file, realRoot);
    if (!opened) return sendPlain(res, 404, 'Not found - did you run "npm run build"?');
  }

  const ext = extname(file).toLowerCase();
  const compressible = COMPRESSIBLE_EXTENSIONS.has(ext);
  const isAsset = file.startsWith(join(root, 'assets') + sep);
  const coding = compressible ? negotiateEncoding(req.headers['accept-encoding']) : 'identity';
  const { data, etag, encoding } = await load(opened, {
    inject: ext === '.html' ? inject : null,
    compressible,
    coding,
    isAsset,
  });

  res.setHeader('etag', etag);
  // Hashed assets never change; everything else (index.html, sw.js, the
  // manifest) must be revalidated so updates and fixes reach users.
  res.setHeader('cache-control', isAsset ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (compressible) appendVary(res, 'Accept-Encoding');
  if (matchesEtag(req.headers['if-none-match'], etag)) {
    res.statusCode = 304;
    return res.end();
  }
  res.setHeader('content-type', MIME[ext] ?? 'application/octet-stream');
  if (encoding) res.setHeader('content-encoding', encoding);
  res.setHeader('content-length', data.length);
  res.end(req.method === 'HEAD' ? undefined : data);
}

/**
 * Builds the request handler: the DAV proxy first, static files otherwise.
 * `root` is the directory to serve (default ./dist next to this folder),
 * `headers` go on every static response, `proxy` is a `handleDavProxy`
 * compatible function, `links` the links written into HTML pages (default:
 * VITE_PRIVACY_URL, VITE_TERMS_URL and VITE_CONTACT_URL from the environment),
 * `cacheBytes` what the static files kept in memory may take in all.
 */
export function createRequestHandler({ root = DIST, headers = securityHeaders(), proxy = handleDavProxy, links = resolveLinks(), daybook = null, cacheBytes = STATIC_CACHE_BYTES } = {}) {
  const base = resolve(root);
  let realBase = null;
  const resolveRealBase = () => {
    if (realBase) return realBase;
    try {
      realBase = realpathSync.native(base);
    } catch {
      return null;
    }
    return realBase;
  };
  const inject = linksInjector(links);
  const load = createFileCache(cacheBytes);
  // Daybook: its sign-in API, and its guard in front of the proxy (server/daybook/daybook.mjs).
  const relay = daybook ? (req, res) => daybook.guardProxy(req, res, proxy) : proxy;
  return async function handleRequest(req, res) {
    try {
      // Daybook: with DAYBOOK_TUNNEL_ONLY, only the reverse proxy is answered.
      if (daybook?.redirectDirect?.(req, res)) return;
      if (daybook && (await daybook.handleApi(req, res))) return;
      if (await relay(req, res)) return;
      // Only static files are compressed: answers from the sign-in API and the
      // DAV proxy can mix secrets with attacker-controlled text (BREACH).
      await serveStatic(req, res, base, resolveRealBase(), headers, inject, load);
    } catch (err) {
      console.error(err);
      if (res.headersSent) return res.destroy();
      sendPlain(res, 500);
    }
  };
}

/** The handler for ./dist with the settings from the environment. */
export const handleRequest = createRequestHandler();

/** How long a stop waits for reads in flight, and for everything when a DAV write is among them (ms). */
export const STOP_GRACE = Object.freeze({ graceMs: 5000, writeGraceMs: 10_000 });

/** Methods that change something on a DAV server; a stop lets these finish. */
const WRITE_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PROPPATCH', 'MKCALENDAR', 'MKCOL', 'MOVE', 'COPY']);
/** server -> the responses of writes still in flight. */
const writesInFlight = new WeakMap();

/** An `http.Server` that is not listening yet. */
export function createAppServer(options) {
  const server = createServer(options ? createRequestHandler(options) : handleRequest);
  // A request that is sent a byte at a time holds its connection no longer than this
  // (Node's own limits are 60 s and 300 s). The largest upload is a 10 MiB calendar object.
  server.headersTimeout = 15_000;
  server.requestTimeout = 120_000;
  // An idle connection stays open longer than the reverse proxy keeps it (cloudflared 90 s, Caddy 120 s), so it is the
  // proxy that closes it. After Node's own 5 s, a request sent at that moment was lost: a 502 out of nowhere.
  server.keepAliveTimeout = 130_000;
  const writes = new Set();
  writesInFlight.set(server, writes);
  server.on('request', (req, res) => {
    if (!WRITE_METHODS.has((req.method ?? '').toUpperCase())) return;
    writes.add(res);
    res.on('close', () => writes.delete(res));
  });
  return server;
}

/**
 * Stops taking connections and resolves once the server may exit. Idle
 * connections close at once and the rest as their answers go out. Reads get
 * `graceMs`; a DAV write the upstream may already have applied gets up to
 * `writeGraceMs` in all, which covers an ordinary write, so that a restart
 * seldom leaves the client unsure whether its change was made. Not longer:
 * the new process cannot take the port before this one has gone, and every
 * request waits for that, so a deploy stays an outage of a few seconds. A
 * write cut off there is reported to the client as failed, which looks again
 * before it repeats it (the next sync).
 */
export function stopGracefully(server, { graceMs = STOP_GRACE.graceMs, writeGraceMs = STOP_GRACE.writeGraceMs } = {}) {
  const writes = writesInFlight.get(server) ?? new Set();
  const started = Date.now();
  return new Promise((resolve) => {
    let timer;
    const done = () => {
      clearInterval(timer);
      resolve();
    };
    server.close(done);
    server.closeIdleConnections();
    timer = setInterval(() => {
      server.closeIdleConnections();
      const elapsed = Date.now() - started;
      if ((elapsed >= graceMs && writes.size === 0) || elapsed >= writeGraceMs) {
        server.closeAllConnections?.();
        done();
      }
    }, Math.min(250, Math.max(10, graceMs)));
  });
}

function isEntryFile() {
  if (!process.argv[1]) return false;
  try {
    // Both sides resolved, so starting through a symlink counts.
    const [entry, self] = [process.argv[1], fileURLToPath(import.meta.url)].map((path) => realpathSync(path));
    return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
  } catch {
    return false;
  }
}

if (isEntryFile()) {
  const port = Number(process.env.PORT) || 8787;
  const host = process.env.HOST || '0.0.0.0';
  // Daybook's sign-in guards the proxy unless explicitly switched off (DAYBOOK_DISABLED=true).
  const daybook = /^(1|true|yes|on)$/i.test((process.env.DAYBOOK_DISABLED ?? '').trim()) ? null : createDaybook();
  if (!daybook) console.warn('daybook: DAYBOOK_DISABLED is set, so the DAV proxy has no sign-in in front of it');
  // Daybook: the web app reaches nothing but its own server (the relay, the
  // sign-in, the address search), so its pages may connect nowhere else.
  // The sealing key is settled before anything is served; if its secrets cannot be moved safely, stop with the reason.
  try {
    await daybook?.ready();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
  const server = createAppServer({ daybook, ...(daybook ? { headers: securityHeaders({ connect: "'self'", noindex: true }) } : {}) });
  server.listen(port, host, () => {
    console.log(`Calendar listening on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    for (const notice of proxyNotices()) console.warn(notice);
  });
  // As PID 1 in a container Node ignores these signals unless they are
  // handled, and the stop would run into its timeout. The unit's
  // TimeoutStopSec (15 s, compose's stop_grace_period too) allows for the writes.
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      if (stopping) return;
      stopping = true;
      void stopGracefully(server).then(() => process.exit(0));
    });
  }
}
