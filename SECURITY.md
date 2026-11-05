# Security

Daybook is a personal project: the web app at calendar.ncbudd.org, its Node server with the sign-in and the DAV relay,
and the Android app.

## Reporting a problem

Please don't open a public issue. Report it privately through GitHub (**Security → Report a vulnerability** on this
repository) or to the repository owner directly, with what you found, how to reproduce it and what it would let
someone do.

## What matters most

- the sign-in (password, authenticator codes, recovery codes, sessions) being bypassed or weakened
- the Fastmail app password reaching a browser, a log, or any host other than the two Fastmail origins
- the DAV relay reaching hosts or networks outside its allow-list, or relaying for someone who isn't signed in
- script injection or a way around the Content-Security-Policy
- the Android app leaking its stored password or calendar data to other apps

A problem that comes from upstream Calendar CE is worth reporting there too:
[github.com/sysoppl/Calendar-CE](https://github.com/sysoppl/Calendar-CE/security).

## Supported versions

Only the latest commit on `main` (what runs on Tower) and the latest Android release get fixes.
