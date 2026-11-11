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

## Supported versions

Only the latest release and the latest commit on `main`, and the latest Android release get fixes.
