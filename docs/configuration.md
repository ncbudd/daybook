# Configuration

Daybook's server reads these settings from its environment. With Docker, you
set them in the `.env` file next to `docker/docker-compose.yml`. Only the
essentials are passed through there. To use any other setting, add a line
`NAME: ${NAME:-}` under `environment:` in the compose file and put `NAME=value`
in `.env`. Without Docker, set them in the service's environment. The server takes a
blank setting as not set; to switch something off, use the word in its row.

[`deploy/calendar.env.example`](../deploy/calendar.env.example) lists every
setting as a ready-made file for running without Docker.

The one secret is the Fastmail app password. Keep the `.env` file readable by
you only.

## The essentials

| Setting | What it does |
| --- | --- |
| `VITE_APP_URL` | The public address of the app, e.g. `https://calendar.example.com`. The DAV proxy answers only requests for its host name. |
| `DAYBOOK_FASTMAIL_USERNAME`, `DAYBOOK_FASTMAIL_APP_PASSWORD` | The Fastmail login the server adds to requests for `caldav.fastmail.com` and `carddav.fastmail.com`. Browsers never see it. A password saved in Settings takes priority. |
| `DAYBOOK_COOKIE_SECURE` | `true` for an HTTPS-only cookie. `false` only while testing over plain `http://` on your own network. |
| `CALENDAR_PROXY_ALLOW` | The CalDAV hosts the proxy may contact (comma separated, wildcards like `*.example.com` allowed). Empty means none, unless `CALENDAR_PROXY_OPEN` is `true`. |
| `CALENDAR_TRUST_PROXY` | The number of reverse proxies in front of this server. See "Who the client is" below. |
| `PORT` | The listening port inside the container (the health check follows it; change the port mapping to match). Default `8787`. |

## Daybook sign-in

The web app signs in with a password and an authenticator code. Create the login
once with `docker compose exec daybook node server/daybook/cli.mjs setup`
(without Docker: `node server/daybook/cli.mjs setup`). The proxy relays only
signed-in requests and adds the Fastmail login itself, for `DAYBOOK_DAV_ORIGIN` and
`DAYBOOK_CARDDAV_ORIGIN` only. Browsers never see it.

| Setting | What it does |
| --- | --- |
| `DAYBOOK_DATA_DIR` | Where the login, sessions and sealed Fastmail app password are kept. The image uses `/data`. |
| `DAYBOOK_FASTMAIL_USERNAME`, `DAYBOOK_FASTMAIL_APP_PASSWORD` | The Fastmail login, as above. A password set here is in the container's environment, where `docker inspect` shows it; one saved in Settings is sealed. |
| `DAYBOOK_FASTMAIL_APP_PASSWORD_FILE` | Path of a file holding the app password (a Docker secret such as `/run/secrets/fastmail_app_password`), so it is not in the environment. Used when `DAYBOOK_FASTMAIL_APP_PASSWORD` is not set; a final line break is ignored. A set file that cannot be read stops the start. |
| `DAYBOOK_DAV_ORIGIN` | The CalDAV server. Default `https://caldav.fastmail.com`. |
| `DAYBOOK_CARDDAV_ORIGIN` | The CardDAV server. Default `https://carddav.fastmail.com`. |
| `DAYBOOK_FEED_HOSTS` | Hosts calendar feeds may come from, without credentials. Empty means Fastmail only. A host named here must also be in `CALENDAR_PROXY_ALLOW`, which the proxy checks after this list. `*` allows calendar subscriptions from any public host, read only; it needs `CALENDAR_PROXY_OPEN=true` and a blank `CALENDAR_PROXY_ALLOW` (`CALENDAR_PROXY_ALLOW=` in `.env`), because a list there still limits the proxy to its hosts. |
| `DAYBOOK_ENCRYPTION_KEY` | The key that seals the app password saved from Settings and the authenticator secret (AES-256-GCM): 32 bytes as 64 hex characters (what `node server/daybook/cli.mjs key` prints) or base64. Set it, and the key stays out of the data folder, so a backup of the data folder alone cannot open them. `node server/daybook/cli.mjs key --new` makes one. Keep a copy somewhere safe: without it those two secrets cannot be opened. Takes priority over the file below. At the next start, an existing `secret.key` in the data folder is removed (its secrets are first re-sealed if it is a different key). |
| `DAYBOOK_ENCRYPTION_KEY_FILE` | Path of a file holding that key in the same text format (a Docker secret such as `/run/secrets/daybook_key`, or a separate mount). Used when `DAYBOOK_ENCRYPTION_KEY` is not set. With neither, the key is `secret.key` in the data folder (made on first start; works, but a backup of the folder then holds the secrets and their key; the server logs a warning). A set file that cannot be read stops the start. |
| `DAYBOOK_AUTH_INTEGRITY` | `auth.json` (user name, password hash, recovery codes, ...) and each saved session carry an integrity check keyed from the key above, so somebody who can write the data folder but has not got the key cannot edit it into a login; a file that fails the check is refused and the server logs why. This is only worth something while the key is kept outside the data folder. Files from Daybook 1.0.28 or older have no check and get it at the first start (logged). Set `required` once that start is done, and a file without the check is refused too, so nobody can strip it off. To set it before that first start, run `node server/daybook/cli.mjs migrate` first. `cli.mjs status` shows whether the check holds. |
| `DAYBOOK_PLACES_URL` | Address search for the Where field, asked through this server. Default `https://photon.komoot.io/api/`. `off` means none. |
| `DAYBOOK_WEATHER_URL` | Weather in the day headings (opt-in in Settings), asked through this server with coordinates rounded to two decimals and kept 3 hours. Default `https://api.open-meteo.com/v1/forecast`. `off` means none. |
| `DAYBOOK_ADDRESS_URL` | Exact US street addresses for searches that start with a house number. Default `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress`. `off` switches it off. |
| `DAYBOOK_COOKIE_SECURE` | `true` always sends an HTTPS-only cookie. `auto` uses an HTTPS-only cookie via an HTTPS reverse proxy and a plain one on `http://` (LAN). `false` is always plain. With `auto`, `X-Forwarded-Proto` counts only from `CALENDAR_TRUSTED_PROXIES` (set it). |
| `DAYBOOK_TUNNEL_ONLY` | `true` answers only the reverse proxy (`CALENDAR_TRUSTED_PROXIES`). A device that opens the port directly, e.g. `http://` on the LAN, is sent to `VITE_APP_URL` instead, so it gets the same HTTPS, cookie and lockout as everyone else. |
| `DAYBOOK_TRUSTED_DAYS` | Days a trusted device stays signed in. Example value `30`. |
| `DAYBOOK_UNTRUSTED_HOURS` | Hours a sign-in on an untrusted device lasts. Example value `2`. |
| `DAYBOOK_SESSION_MAX_DAYS` | The longest a sign-in lasts from the moment it was made, however often it is used. Then the password and code are asked for again. Example value `90`. |
| `DAYBOOK_DISABLED` | `true` removes the sign-in in front of the proxy (upstream behaviour). |

## Listening

Only the reverse proxy on the host talks to the server.

| Setting | What it does |
| --- | --- |
| `HOST` | The address the server listens on. The image uses `0.0.0.0`; without Docker use `127.0.0.1`. |
| `PORT` | The listening port. Default `8787`. |

## The address of the app

| Setting | What it does |
| --- | --- |
| `VITE_APP_URL` | The address of the app. The DAV proxy answers only requests whose Host is the host of this address, an IP address or a local name, so that a page that points its own name at this server cannot use it. |
| `CALENDAR_PUBLIC_HOSTS` | Other host names this server is reached by (comma separated, `*.example.com` allowed), besides the host of `VITE_APP_URL`. The proxy answers only requests for those, IP addresses and local names, which keeps out pages that rebind their name to this server. A server reached by another name has to list it here, or its proxy requests get 421. |
| `VITE_PRIVACY_URL`, `VITE_TERMS_URL`, `VITE_CONTACT_URL` | Links the app shows: your privacy policy, terms of service and a contact page or `mailto:` address. An empty one is not shown. The server puts the ones set here into the page it serves, ahead of any the bundle was built with. |

## Who the client is

| Setting | What it does |
| --- | --- |
| `CALENDAR_TRUST_PROXY` | The number of reverse proxies that each add an address to `X-Forwarded-For` between the browser and this server. Only then is the client address taken from that header. The DAV proxy's request budgets are per client address: too low a number puts every visitor into one budget, too high a number lets a client pick its own address and with it a fresh budget. Set it only when the port is reachable through the proxy alone, and not higher than the real number. Default `0`. |
| `CALENDAR_TRUSTED_PROXIES` | The addresses the reverse proxy connects from (IPs or CIDR ranges). When set, `X-Forwarded-For` is believed only from these, so a device that opens the port directly cannot choose its own address (and with it a fresh sign-in budget). Name the proxy as narrowly as you can: a whole range such as `172.16.0.0/12` also trusts every other container and Docker's gateway (where connections to a published port from the host and over IPv6 can appear from). Best: put the proxy on its own Docker network with a fixed address and list that one address. **With `CALENDAR_TRUST_PROXY` above 0 and no list, any peer that reaches the port counts as the proxy** (the server warns at start): keep `DAYBOOK_BIND` at `127.0.0.1`, or set this when you open the port to your network. Without a list a sign-in is a little stricter: it believes `X-Forwarded-For` only from a peer on a private network or loopback, never from one on the internet. The Docker compose file passes it through from `.env`. |
| `CALENDAR_CLIENT_IP_HEADER` | A header holding the visitor's one address that the reverse proxy writes itself, such as `cf-connecting-ip` behind Cloudflare (a tunnel or the orange cloud). It is believed only from an address in `CALENDAR_TRUSTED_PROXIES` and ignored without that list (the server warns at start). When present it takes the place of `X-Forwarded-For`, so the hop count no longer matters for those requests. |

Examples for `CALENDAR_TRUST_PROXY`:

```
browser -> CDN -> nginx/Caddy on this host -> server   = 2
browser -> nginx/Caddy on this host -> server          = 1
browser -> Cloudflare Tunnel (cloudflared) -> server    = 1
browser -> server                                      = 0
```

If the number is higher than the proxies that really add to the header, the
server logs once that `X-Forwarded-For` has fewer entries than
`CALENDAR_TRUST_PROXY`.

### Behind Cloudflare: limit sign-ins at the edge

Addresses that signed in before get their own lane. Every other address waits
in one shared line of 20, one place per IPv4 address or IPv6 /48. Somebody with
about 20 addresses (Tor exits, a few IPv6 ranges) can keep that line full. While
they do, a sign-in from a network you have not used before (travelling, mobile
data) gets "Too many sign-ins at once". They still cannot guess the password and
code. If Cloudflare is in front, stop this before it reaches the server. In
the dashboard, under Security, then WAF:

- **Rate limiting rule.** When the incoming request matches
  `http.request.method eq "POST" and http.request.uri.path eq "/api/daybook/login"`,
  count per IP and block, for example 5 requests in 10 seconds, for as long as
  your plan allows. Use Block, not a challenge: the app signs in with `fetch`,
  which cannot show a challenge page.
- **Custom rule, optional.** Block or challenge `ip.src.country eq "T1"` (Tor)
  for the same path, or Managed Challenge for the whole host so a browser can
  pass it before it signs in.

Neither needs a change in Daybook.

## The DAV proxy

The app relays CalDAV for browsers, so it sees the passwords of those accounts
in transit. Either name the servers it may reach, or switch it off.

| Setting | What it does |
| --- | --- |
| `CALENDAR_PROXY_ALLOW` | The CalDAV hosts the proxy may contact (comma separated, wildcards like `*.example.com` allowed). Empty means none, unless `CALENDAR_PROXY_OPEN` is `true`. Exact entries that are addresses, names without a dot or names under `.local`/`.lan`/`.internal`/`.home.arpa` may be on a private or LAN address. |
| `CALENDAR_PROXY_PRIVATE_HOSTS` | Dotted names of your own servers that live on a private network (e.g. `dav.home.example`). Allowed as if listed above. The names in `CALENDAR_PROXY_ALLOW` must resolve to public addresses, so these go here instead. |
| `CALENDAR_PROXY_OPEN` | `true` lets the proxy contact any public host while the lists above are empty: an open relay for whoever reaches the port. Only for a server that you alone use. Never on a server other people use. Default `false`. |
| `CALENDAR_PROXY_ALLOW_PRIVATE` | `true` lets the proxy reach loopback and LAN addresses for every host. Leave it off unless the server only serves a network you trust. Default `false`. |
| `CALENDAR_PROXY_ALLOW_HTTP` | `true` lets plain `http://` requests with a password reach public addresses (the password then crosses the internet unencrypted). By default those go only to servers on a private network. Requests without a password (public feeds) go anywhere. Default `false`. |
| `CALENDAR_PROXY_DISABLED` | `true` switches the DAV proxy off altogether. CalDAV accounts in the browser then only work with servers that send CORS headers. The Android app never uses the proxy. Default `false`. |

### Request budget

Per client address (IPv6: per /64). Requests over a limit wait up to 30 s for
their turn, then get 429 or 503.

| Setting | What it does |
| --- | --- |
| `CALENDAR_PROXY_RATE` | Requests per minute in the long run. `0` = unlimited. Default `600`. |
| `CALENDAR_PROXY_BURST` | Requests allowed at once before the rate applies. Default `300`. |
| `CALENDAR_PROXY_CLIENT_CONCURRENCY` | Requests in flight per client. `0` = unlimited. Default `6`. |
| `CALENDAR_PROXY_CONCURRENCY` | Requests in flight in total. `0` = unlimited. Each may buffer a 10 MiB request body, so keep this number times 10 MiB well below the memory limit. Default `32`: together at most 128 MiB (one client a quarter), which fits a 512 MB limit. |
| `CALENDAR_PROXY_AUTH_FAILURES` | Answers 401 (wrong password) one client may get through the proxy in 10 minutes. Past it, its requests with a password get 429 for a while, so the proxy cannot be used to try passwords. `0` = unlimited. Default `20`. |
| `CALENDAR_PROXY_LOG` | The proxy logs one line per request: client address, method, target host, status and duration; never paths, credentials or content. `false` turns the lines off. Default `true`. |

## Headers

| Setting | What it does |
| --- | --- |
| `CALENDAR_HSTS` | The `Strict-Transport-Security` header. Browsers honour it only over HTTPS. `off` removes it; any other value replaces the default, `max-age=63072000; includeSubDomains`. |

## Container limits

The compose files also set a few limits. They are not settings of the server.

- `mem_limit: 512m` caps what a flood of large proxy requests can take from the host.
- The log driver keeps three 10 MB files, so the per-request lines do not grow forever.
- `stop_grace_period: 15s` lets DAV writes in flight finish when the server stops (up to 10 s).
- The container is read-only, drops all capabilities and cannot gain privileges. Its only writable place is `/data`.
