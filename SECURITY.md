# Security

Daybook is a personal project: the web app, its Node server with the sign-in and the DAV relay,
and the Android app.

## Reporting a problem

Please don't open a public issue. Report it privately through GitHub's private vulnerability reporting
(**Security → Report a vulnerability**, or a security advisory, on
[github.com/ncbudd/daybook](https://github.com/ncbudd/daybook)), with what you found, how to reproduce it and what it
would let someone do.

## What matters most

- the sign-in (password, authenticator codes, recovery codes, sessions) being bypassed or weakened
- the Fastmail app password reaching a browser, a log, or any host other than the two Fastmail origins
- the DAV relay reaching hosts or networks outside its allow-list, or relaying for someone who isn't signed in
- script injection or a way around the Content-Security-Policy
- the Android app leaking its stored password or calendar data to other apps

## What is stored where

The server keeps its state in the data folder (`DAYBOOK_DATA_DIR`, `/data` in the container):

- `auth.json`: the user name, the scrypt password hash, the authenticator secret **sealed** (AES-256-GCM, field `totpBox`),
  hashes of the recovery codes, and the wrong-code lock. An authenticator secret found in the clear (older versions) is sealed at the next start.
- `sessions.json`: hashes of session tokens, never the tokens.
- `fastmail.json`: the Fastmail app password saved from Settings, **sealed** with the same key.
- `secret.key`: the sealing key, **only when `DAYBOOK_ENCRYPTION_KEY` / `DAYBOOK_ENCRYPTION_KEY_FILE` are not set**.

Set the key in the server's environment (or a file outside the data folder, such as a Docker secret) and a backup of the data
folder alone holds only sealed values and hashes: it cannot sign anyone in or reach Fastmail, because the key is not in it. On
the first start with a key set, an existing `secret.key` is removed (secrets sealed with a different key are re-sealed first;
if that fails, the old file is kept and the server refuses to start). Without a configured key a new install still works, with
the key in the data folder next to what it seals, and the server logs a warning. Keep a copy of the key outside the server: lose it and the
saved Fastmail password and authenticator secret cannot be opened (remove `auth.json` and `fastmail.json`, then run `setup` again).
The key is 32 bytes as 64 hex characters or base64; `node server/daybook/cli.mjs key` shows it and `key --new` makes one. It is never logged.

## Supported versions

Only the latest release and the latest commit on `main`, and the latest Android release get fixes.
