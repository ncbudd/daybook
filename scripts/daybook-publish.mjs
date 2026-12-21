// Daybook: builds the signed Android APK and publishes it to Cloudflare R2
// (bucket airwave-updates, folder daybook/ at https://updates.ncbudd.org/daybook/),
// where the app's updater (AppUpdatePlugin) finds it.
//
//   node scripts/daybook-publish.mjs [--notes "What changed"] [--dry-run] [--no-build] [--no-github | --github-only] [--allow-dirty] [--skip-ci-check]
//
// After the R2 upload it also tags HEAD vX.Y.Z, pushes the tag (which starts the
// Docker image workflow, .github/workflows/release.yml) and creates the GitHub
// Release with the APK, SHA256SUMS.txt and notes. --no-github skips those three;
// --github-only runs only those three (after a failure past the R2 upload).
// Every step can be re-run after a failure. Needs `gh` logged in. See docs/RELEASING.md.
//
// Needs: the signing key (android/keystore.properties, git-ignored), JDK 21,
// the Android SDK, and wrangler logged in (`npx wrangler@4 whoami`).
// The version is package.json's; bump it first (the versionCode follows from it).
import { spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const BUCKET = 'airwave-updates';
const FOLDER = 'daybook';
const BASE_URL = `https://updates.ncbudd.org/${FOLDER}/`;
const KNOWN_FLAGS = new Set(['--dry-run', '--no-build', '--no-github', '--github-only', '--allow-dirty', '--skip-ci-check']);
const args = process.argv.slice(2);
let dry = false;
let noBuild = false;
let noGithub = false;
let githubOnly = false;
let allowDirty = false;
let skipCiCheck = false;
let notes = '';
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--notes') {
    const value = args[i + 1];
    if (!value || value.startsWith('--')) throw new Error('--notes requires a text argument');
    notes = value;
    i += 1;
  } else if (KNOWN_FLAGS.has(arg)) {
    if (arg === '--dry-run') dry = true;
    else if (arg === '--no-build') noBuild = true;
    else if (arg === '--no-github') noGithub = true;
    else if (arg === '--github-only') githubOnly = true;
    else if (arg === '--allow-dirty') allowDirty = true;
    else if (arg === '--skip-ci-check') skipCiCheck = true;
  } else {
    throw new Error(`Unknown option: ${arg}`);
  }
}
if (noGithub && githubOnly) throw new Error('--no-github and --github-only cannot be used together');

function run(command, cwd = process.cwd(), env = process.env) {
  console.log(`> ${command}`);
  const result = spawnSync(command, { stdio: 'inherit', shell: true, cwd, env });
  if (result.status !== 0) throw new Error(`Failed: ${command}`);
}

/** Runs a program with an argument list; returns its status and output. */
function capture(program, programArgs, { allowFail = false } = {}) {
  const result = spawnSync(program, programArgs, { encoding: 'utf8' });
  if (result.status !== 0 && !allowFail) throw new Error(`Failed: ${program} ${programArgs.join(' ')}\n${result.stderr ?? ''}`);
  return { status: result.status, out: (result.stdout ?? '').trim() };
}
function runArgs(program, programArgs) {
  console.log(`> ${program} ${programArgs.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
  const result = spawnSync(program, programArgs, { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`Failed: ${program} ${programArgs[0]}`);
}

// Daybook's own release tags: vMAJOR.MINOR.PATCH.
const OWN_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;

/** The newest Daybook tag older than this one, or null. */
function previousTag(tag) {
  // The same ordering as the Android version code.
  const number = (t) => {
    const [, a, b, c] = t.match(OWN_TAG).map(Number);
    return a * 1_000_000 + b * 1_000 + c;
  };
  const older = capture('git', ['tag', '--list', 'v*']).out.split('\n').map((t) => t.trim()).filter((t) => OWN_TAG.test(t) && number(t) < number(tag));
  return older.sort((a, b) => number(b) - number(a))[0] ?? null;
}

/** Commit subjects since the previous Daybook tag, without merges and version-only commits. */
function changeList(tag) {
  const prev = previousTag(tag);
  const range = prev ? [`${prev}..HEAD`] : ['-1'];
  const subjects = capture('git', ['log', '--no-merges', '--format=%s', ...range]).out.split('\n');
  return subjects
    .map((s) => s.trim())
    .filter((s) => s && !/^Daybook \d+\.\d+\.\d+$/.test(s))
    .map((s) => s.replace(/^Daybook(?: \d+\.\d+\.\d+)?: /, ''))
    .filter(Boolean)
    .map((s) => `- ${s.charAt(0).toUpperCase()}${s.slice(1)}`);
}

// --- The APK must be this package.json's version -------------------------------------------
// --no-build ships whatever the last build left (possibly an older version), and a phone would
// refuse it only after it was uploaded. So the version is read from the APK itself.

/** The Android SDK folder: ANDROID_HOME, ANDROID_SDK_ROOT or sdk.dir of android/local.properties. */
function sdkDir() {
  for (const dir of [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]) if (dir && existsSync(dir)) return dir;
  const file = join('android', 'local.properties');
  if (existsSync(file)) {
    const line = readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith('sdk.dir='));
    if (line) return line.slice('sdk.dir='.length).replace(/\\(.)/g, '$1').trim();
  }
  return null;
}

/** The newest build-tools aapt2, or null. */
function findAapt2() {
  const sdk = sdkDir();
  const tools = sdk ? join(sdk, 'build-tools') : null;
  if (!tools || !existsSync(tools)) return null;
  const exe = process.platform === 'win32' ? 'aapt2.exe' : 'aapt2';
  const newest = readdirSync(tools).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const dir of newest) if (existsSync(join(tools, dir, exe))) return join(tools, dir, exe);
  return null;
}

/** versionCode and versionName from `aapt2 dump badging` output, or null. */
function parseBadging(text) {
  const m = /^package: .*\bversionCode='(\d+)'.* versionName='([^']*)'/m.exec(text);
  return m ? { versionCode: Number(m[1]), versionName: m[2] } : null;
}

/** The version of the built APK: from the APK (aapt2), else from the build's output-metadata.json. Throws when neither can say. */
function apkVersion(file, metadataFile) {
  const aapt2 = findAapt2();
  if (aapt2) {
    const badging = capture(aapt2, ['dump', 'badging', file]).out;
    const found = parseBadging(badging);
    if (!found) throw new Error(`Could not read the version of ${file} (aapt2 dump badging).`);
    return found;
  }
  if (metadataFile && existsSync(metadataFile)) {
    const meta = JSON.parse(readFileSync(metadataFile, 'utf8'));
    const element = (meta.elements ?? []).find((e) => e.outputFile === basename(file));
    if (element && Number.isInteger(element.versionCode) && element.versionName) return { versionCode: element.versionCode, versionName: element.versionName };
  }
  throw new Error(`Cannot tell which version ${file} is: no aapt2 (Android SDK build-tools) and no matching output-metadata.json. Not publishing.`);
}

/** Fails closed unless the APK is the version package.json says. */
function verifyApkVersion(file, metadataFile, expected) {
  const found = apkVersion(file, metadataFile);
  if (found.versionCode !== expected.versionCode || found.versionName !== expected.versionName) {
    throw new Error(`${file} is version ${found.versionName} (${found.versionCode}), but package.json says ${expected.versionName} (${expected.versionCode}); build it again (run without --no-build).`);
  }
  console.log(`APK version verified: ${found.versionName} (${found.versionCode}).`);
}

// --- Local .env files must not shape the release -------------------------------------------
// Vite reads VITE_* from the environment and from .env files in the repo folder (links, the proxy
// address); a release build is the same for everyone, so both are kept away from it.
const VITE_ENV_FILES = ['.env', '.env.local', '.env.production', '.env.production.local'];

/** The environment without VITE_* variables. */
function cleanBuildEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('VITE_')));
}

/** Runs `build` with the .env files that Vite would load for a production build moved aside; always put back. */
function withoutEnvFiles(build) {
  const held = [];
  const restore = () => {
    while (held.length) {
      const [from, to] = held.pop();
      if (existsSync(to) && !existsSync(from)) renameSync(to, from);
    }
  };
  process.once('exit', restore);
  try {
    for (const file of VITE_ENV_FILES) {
      if (!existsSync(file)) continue;
      const aside = `${file}.held-by-daybook-publish`;
      if (existsSync(aside)) throw new Error(`${aside} is left over from an interrupted publish: move it back to ${file} (or delete it), then run again.`);
      renameSync(file, aside);
      held.push([file, aside]);
      console.log(`Building without ${file} (put back afterwards).`);
    }
    return build();
  } finally {
    restore();
  }
}

/**
 * Phones are offered the update before the tag and the image exist, so what would stop those later
 * is looked for first: HEAD must be on GitHub's main (release.yml refuses any other tag), the tag must
 * not stand on another commit, and the Tests workflow must have passed for exactly this commit.
 */
function checkReadyToRelease(tag) {
  runArgs('git', ['fetch', '--quiet', 'origin', 'main']);
  const head = capture('git', ['rev-parse', 'HEAD']).out;
  if (capture('git', ['merge-base', '--is-ancestor', head, 'origin/main'], { allowFail: true }).status !== 0) {
    throw new Error('HEAD is not on origin/main: push main first, then publish.');
  }
  const remoteTag = capture('git', ['ls-remote', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`]).out;
  if (remoteTag && !remoteTag.includes(head)) throw new Error(`Tag ${tag} already exists on GitHub on another commit; bump the version.`);
  if (skipCiCheck) {
    console.warn('--skip-ci-check: not looking at the Tests workflow.');
    return;
  }
  const runs = JSON.parse(capture('gh', ['run', 'list', '--workflow', 'test.yml', '--commit', head, '--json', 'status,conclusion']).out || '[]');
  if (runs.some((r) => r.conclusion === 'success')) {
    console.log(`Tests passed on GitHub for ${head.slice(0, 9)}.`);
    return;
  }
  const state = runs.length ? runs.map((r) => r.conclusion || r.status).join(', ') : 'no run found';
  throw new Error(`The Tests workflow has not passed for ${head.slice(0, 9)} (${state}): wait for it or fix it (--skip-ci-check publishes anyway).`);
}

function checkReleaseText(text) {
  if (/\b(claude|anthropic)\b/i.test(text) || /\bAI\b/.test(text)) {
    throw new Error('The release notes mention Claude or AI; reword the --notes text or the commit subjects.');
  }
}

function releaseNotes(tag, ver, text, sha) {
  const changes = changeList(tag);
  const body = [
    text.trim(),
    changes.length ? `## Changes\n\n${changes.join('\n')}` : '',
    [
      '## Install',
      '',
      `- **Android:** download \`Daybook-${ver}.apk\` below and open it (allow installing from your browser or file manager when asked). An installed copy updates itself in the app.`,
      `- **Docker:** \`docker pull ghcr.io/ncbudd/daybook:${tag}\`. Setup: https://github.com/ncbudd/daybook/blob/${tag}/docs/install.md`,
    ].join('\n'),
    `## Checksum\n\nSHA-256 of \`Daybook-${ver}.apk\`:\n\n\`${sha}\``,
  ]
    .filter(Boolean)
    .join('\n\n');
  checkReleaseText(body);
  return `${body}\n`;
}

/** Tags HEAD, pushes the tag, writes SHA256SUMS.txt and creates (or updates) the GitHub Release. */
function publishGithub(tag, ver, apkPath, apkName, sha) {
  const notesBody = releaseNotes(tag, ver, notes, sha);
  if (capture('git', ['status', '--porcelain']).out) console.warn('Warning: the working tree has uncommitted changes; the tag points at the last commit.');
  const head = capture('git', ['rev-parse', 'HEAD']).out;
  const existing = capture('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`], { allowFail: true });
  if (existing.status === 0) {
    if (existing.out !== head) throw new Error(`Tag ${tag} already exists on another commit (${existing.out.slice(0, 9)}, HEAD is ${head.slice(0, 9)}); bump the version or move the tag by hand.`);
    console.log(`Tag ${tag} is already at HEAD.`);
  } else {
    runArgs('git', ['tag', '-a', tag, '-m', `Daybook ${ver}`]);
  }
  // Starts the image workflow. Pushing a tag that is already there changes nothing.
  runArgs('git', ['push', 'origin', `refs/tags/${tag}`]);

  const sums = join('out', 'SHA256SUMS.txt');
  writeFileSync(sums, `${sha}  ${apkName}\n`);
  const notesFile = join('out', 'release-notes.md');
  writeFileSync(notesFile, notesBody);

  const exists = capture('gh', ['release', 'view', tag], { allowFail: true }).status === 0;
  if (exists) {
    console.log(`Release ${tag} exists: updating its notes and assets.`);
    runArgs('gh', ['release', 'edit', tag, '--title', `Daybook ${ver}`, '--notes-file', notesFile, '--latest']);
    runArgs('gh', ['release', 'upload', tag, apkPath, sums, '--clobber']);
  } else {
    runArgs('gh', ['release', 'create', tag, apkPath, sums, '--title', `Daybook ${ver}`, '--notes-file', notesFile, '--latest']);
  }
  console.log(`GitHub Release ${tag} done; the image workflow builds ghcr.io/ncbudd/daybook:${tag}.`);
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const versionMatch = String(version ?? '').match(/^(\d+)\.(\d+)\.(\d+)$/);
if (!versionMatch) throw new Error(`Invalid package.json version: ${version}`);
const [major, minor, patch] = versionMatch.slice(1).map(Number);
const versionCode = major * 1_000_000 + minor * 1_000 + patch;
if (!existsSync('android/keystore.properties') && !process.env.ANDROID_KEYSTORE_FILE) throw new Error('No signing key: android/keystore.properties is missing');
if (!dry && !allowDirty && capture('git', ['status', '--porcelain']).out) {
  throw new Error('The working tree has uncommitted changes; commit or stash them first (or pass --allow-dirty).');
}

// Fail fast before building, uploading, or tagging if --notes or commit subjects fail the release-notes check.
if (noGithub) checkReleaseText(notes);
else releaseNotes(`v${version}`, version, notes, '0'.repeat(64));
if (!dry && !githubOnly) checkReadyToRelease(`v${version}`);

// Re-run of the GitHub half only (the R2 upload already worked): uses out/Daybook-X.Y.Z.apk as it is.
if (githubOnly) {
  const apkName = `Daybook-${version}.apk`;
  const file = join('out', apkName);
  if (!existsSync(file)) throw new Error(`${file} is missing; run the publish without --github-only`);
  verifyApkVersion(file, null, { versionCode, versionName: version });
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (dry) {
    console.log(releaseNotes(`v${version}`, version, notes, sha));
    console.log('Dry run: no tag, no GitHub Release.');
  } else {
    publishGithub(`v${version}`, version, file, apkName, sha);
  }
  process.exit(0);
}

// What is live now: the same version again would not reach any phone.
const live = await fetch(`${BASE_URL}latest.json`, { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : null))
  .catch(() => null);
if (live && live.versionCode >= versionCode && !dry) throw new Error(`Version ${version} (${versionCode}) is not newer than the published ${live.versionName} (${live.versionCode}); bump package.json`);
// The notices carry the version and CI checks them: a release from a commit whose notices are stale
// would leave the tagged commit failing its checks.
if (!dry && spawnSync('node', ['scripts/third-party-notices.mjs', '--check'], { stdio: 'inherit' }).status !== 0) {
  throw new Error('public/THIRD-PARTY-NOTICES.txt is out of date: run `npm run licenses`, commit it, then publish again.');
}

if (!noBuild) {
  // The web bundle is made with no VITE_* from the shell or from .env files; only the repo decides what ships.
  withoutEnvFiles(() => run('node scripts/android-sync.mjs', process.cwd(), cleanBuildEnv(process.env)));
  const javaHome = process.env.JAVA_HOME || 'C:/Program Files/Eclipse Adoptium/jdk-21.0.12.101-hotspot';
  const gradlew = join(process.cwd(), 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  run(`"${gradlew}" :app:assembleRelease --no-daemon -q`, join(process.cwd(), 'android'), { ...cleanBuildEnv(process.env), JAVA_HOME: javaHome });
}

const built = 'android/app/build/outputs/apk/release/app-release.apk';
// With --no-build this is whatever the last build left: it must be the version about to be announced.
verifyApkVersion(built, 'android/app/build/outputs/apk/release/output-metadata.json', { versionCode, versionName: version });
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
  if (noGithub) console.log('--no-github: no tag, no GitHub Release.');
  else publishGithub(`v${version}`, version, apk, name, sha256);
}
