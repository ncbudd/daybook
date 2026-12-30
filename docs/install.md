# Install Daybook

Daybook has two parts. The server (a Docker container) serves the web app. The Android app is a separate APK. You can use either one or both.

## Server with Docker

You need Docker with the Compose plugin, a Fastmail account with an app password, and a reverse proxy that gives the app a TLS (https) address.

1. Make a folder and go into it:

   ```
   mkdir daybook && cd daybook
   ```

2. Download the compose file and the example settings. These links use the files on `main`. To match a release exactly, replace `main` with its tag, such as `v1.0.22`:

   ```
   curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/ncbudd/daybook/main/docker/docker-compose.yml
   curl -fsSL -o .env https://raw.githubusercontent.com/ncbudd/daybook/main/docker/example.env
   ```

   With `wget`: `wget -O docker-compose.yml <link>` and `wget -O .env <link>`.

3. Edit `.env`. At least set `VITE_APP_URL` (the address people will use, for example `https://calendar.example.com`) and your Fastmail user name and app password. Keep the file private: `chmod 600 .env`.

4. Start it:

   ```
   docker compose up -d
   ```

5. Create your login (a password and an authenticator code):

   ```
   docker compose exec daybook node server/daybook/cli.mjs setup
   ```

6. Put a TLS reverse proxy in front. Daybook listens on `127.0.0.1:8787` and speaks plain HTTP, so the proxy must run on the same machine and pass requests to that port. With Caddy, this is the whole config:

   ```
   calendar.example.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

   Keep `CALENDAR_TRUST_PROXY=1` in `.env` for one proxy on the same machine. Static files are compressed with Brotli or gzip by Daybook itself, so the proxy needs no compression settings.

7. Open your address in a browser and sign in.

Other settings are explained in [configuration.md](configuration.md).

### Update

Read what changed on the [releases page](https://github.com/ncbudd/daybook/releases), put the new tag in `.env` (`DAYBOOK_VERSION=v1.0.29`, say), then:

```
docker compose pull && docker compose up -d
```

To go back to an earlier release, put its tag there the same way, but not to a version older than `v1.0.29`: 1.0.28 and older change the login file without renewing its integrity check, and a newer version then refuses every sign-in (error 503, `auth-integrity`).

Your data is in the `/data` volume and stays. Nothing is updated until you change `DAYBOOK_VERSION`. `DAYBOOK_VERSION=release` follows every new release instead, but then an image you never looked at arrives with the next pull.

### Back up

Back up the `daybook-data` volume (or the folder you set as `DAYBOOK_DATA`). It holds your login, sessions and the sealed Fastmail password. Your calendar itself lives at Fastmail.

### Build from source

For development, `docker compose up -d --build` in the repository builds the image from the code. See the compose file in the repository root.

## Android

1. On your phone, open the [latest release](https://github.com/ncbudd/daybook/releases/latest) and download `Daybook-X.Y.Z.apk`.
2. Open the file. When Android asks, allow installing apps from that source (your browser or file manager).
3. Open Daybook and add your calendar account.

A CalDAV server on your home network also works. From Android 17 on, the phone asks once whether Daybook may use "nearby devices": allow it, or Daybook cannot reach that server. With Fastmail the question never comes.

After that, the app finds new versions itself. It checks `https://updates.ncbudd.org/daybook/` and installs only updates signed with Daybook's key. You do not need to download the APK again.

To check the download, compare its SHA-256 with `SHA256SUMS.txt` from the same release.

Once the repository is public, [Obtainium](https://github.com/ImranR98/Obtainium) can also track the GitHub Releases: add `https://github.com/ncbudd/daybook` as the source.
