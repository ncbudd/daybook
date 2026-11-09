// Daybook: builds the signed Android APK and publishes it to Cloudflare R2
// (bucket airwave-updates, folder daybook/ at https://updates.ncbudd.org/daybook/),
// where the app's updater (AppUpdatePlugin) finds it.
//
//   node scripts/daybook-publish.mjs [--notes "What changed"] [--dry-run] [--no-build]
//
// Needs: the signing key (android/keystore.properties, git-ignored), JDK 21,
// the Android SDK, and wrangler logged in (`npx wrangler@4 whoami`).
// The version is package.json's; bump it first (the versionCode follows from it).
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BUCKET = 'airwave-updates';
const FOLDER = 'daybook';
const BASE_URL = `https://updates.ncbudd.org/${FOLDER}/`;
const args = process.argv.slice(2);
const dry = args.includes('--dry-run');
const noBuild = args.includes('--no-build');
const notesAt = args.indexOf('--notes');
const notes = notesAt >= 0 ? (args[notesAt + 1] ?? '') : '';

function run(command, cwd = process.cwd(), env = process.env) {
  console.log(`> ${command}`);
  const result = spawnSync(command, { stdio: 'inherit', shell: true, cwd, env });
  if (result.status !== 0) throw new Error(`Failed: ${command}`);
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const [major, minor, patch] = version.match(/^(\d+)\.(\d+)\.(\d+)/).slice(1).map(Number);
const versionCode = major * 1_000_000 + minor * 1_000 + patch;
if (!existsSync('android/keystore.properties') && !process.env.ANDROID_KEYSTORE_FILE) throw new Error('No signing key: android/keystore.properties is missing');

// What is live now: the same version again would not reach any phone.
const live = await fetch(`${BASE_URL}latest.json`, { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : null))
  .catch(() => null);
if (live && live.versionCode >= versionCode && !dry) throw new Error(`Version ${version} (${versionCode}) is not newer than the published ${live.versionName} (${live.versionCode}); bump package.json`);

if (!noBuild) {
  run('node scripts/android-sync.mjs');
  const javaHome = process.env.JAVA_HOME || 'C:/Program Files/Eclipse Adoptium/jdk-21.0.12.101-hotspot';
  const gradlew = join(process.cwd(), 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  run(`"${gradlew}" :app:assembleRelease --no-daemon -q`, join(process.cwd(), 'android'), { ...process.env, JAVA_HOME: javaHome });
}

const built = 'android/app/build/outputs/apk/release/app-release.apk';
const name = `Daybook-${version}.apk`;
mkdirSync('out', { recursive: true });
const apk = join('out', name);
copyFileSync(built, apk);
const bytes = readFileSync(apk);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const manifest = {
  versionCode,
  versionName: version,
  url: `${BASE_URL}${name}`,
  sha256,
  size: statSync(apk).size,
  published: new Date().toISOString(),
  notes,
};
// The app installs only what this key signed (AppUpdatePlugin.signedText / MANIFEST_KEY).
// The key stays on this PC: ../daybook-keys/update-signing-key.pem, or DAYBOOK_UPDATE_KEY.
const keyPath = process.env.DAYBOOK_UPDATE_KEY || join('..', 'daybook-keys', 'update-signing-key.pem');
if (existsSync(keyPath)) {
  const text = ['daybook-update-v1', manifest.versionCode, manifest.versionName, manifest.url, manifest.sha256.toLowerCase(), manifest.size].join('\n');
  manifest.signature = sign('sha256', Buffer.from(text, 'utf8'), createPrivateKey(readFileSync(keyPath))).toString('base64');
} else if (!dry) {
  throw new Error(`No update signing key at ${keyPath}: phones would refuse this update`);
}
writeFileSync(join('out', 'latest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(manifest);

if (dry) {
  console.log('Dry run: nothing uploaded.');
} else {
  const wrangler = 'npx --yes wrangler@4';
  run(`${wrangler} r2 object put ${BUCKET}/${FOLDER}/${name} --file "${apk}" --content-type application/vnd.android.package-archive --remote`);
  // Last, so a phone never sees a version whose APK is not there yet; never cached.
  run(`${wrangler} r2 object put ${BUCKET}/${FOLDER}/latest.json --file out/latest.json --content-type application/json --cache-control no-cache --remote`);
  console.log(`Published Daybook ${version}: ${manifest.url}`);
}
