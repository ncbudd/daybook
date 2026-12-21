import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildRecord, checkBuildRecord, publishedVersion } from './release-checks.mjs';

describe('the published version', () => {
  it('is read from latest.json, and is none only when there is no such file', () => {
    expect(publishedVersion(200, '{"versionCode": 1000031, "versionName": "1.0.31", "url": "x"}')).toEqual({ versionCode: 1_000_031, versionName: '1.0.31' });
    expect(publishedVersion(404, '<html>Not found</html>')).toBeNull();
  });

  it.each([204, 301, 401, 403, 429, 500, 502, 503])('stops on status %i', (status) => {
    expect(() => publishedVersion(status, '{"versionCode": 1}')).toThrow(`answered ${status}`);
  });

  it.each(['', '<html>Sign in</html>', 'null', '{}', '[]', '{"versionCode": "1000031"}', '{"versionCode": 0}'])('stops on a 200 that does not hold it (%j)', (text) => {
    expect(() => publishedVersion(200, text)).toThrow('holds no versionCode');
  });
});

describe('the record of a build', () => {
  const commit = 'a'.repeat(40);
  const sha256 = 'b'.repeat(64);
  const file = 'out/Daybook-1.0.32.apk';
  const now = { file, sha256, head: commit };

  it('lets the very APK of this commit through', () => {
    expect(checkBuildRecord(buildRecord({ commit, sha256, clean: true }), now)).toBe(commit);
  });

  it('refuses an APK without one, another APK and another commit', () => {
    for (const text of [null, '', '{', '{}', 'null', '{"commit": 1, "sha256": 2}']) expect(() => checkBuildRecord(text, now), String(text)).toThrow('Nothing says which commit');
    expect(() => checkBuildRecord(buildRecord({ commit, sha256: 'c'.repeat(64), clean: true }), now)).toThrow('another SHA-256');
    expect(() => checkBuildRecord(buildRecord({ commit: 'd'.repeat(40), sha256, clean: true }), now)).toThrow(/built from commit ddddddddd, but HEAD is aaaaaaaaa.*git checkout d{40}/);
  });

  it('refuses an APK built with uncommitted changes, unless those are allowed', () => {
    const dirty = buildRecord({ commit, sha256, clean: false });
    expect(() => checkBuildRecord(dirty, now)).toThrow('uncommitted changes');
    expect(checkBuildRecord(dirty, { ...now, allowDirty: true })).toBe(commit);
    // A record that does not say is not taken for a clean one.
    expect(() => checkBuildRecord(JSON.stringify({ commit, sha256 }), now)).toThrow('uncommitted changes');
  });
});

describe('the publish script (read, never run)', () => {
  const script = readFileSync(new URL('./daybook-publish.mjs', import.meta.url), 'utf8');
  const main = script.slice(script.indexOf('const { version } = JSON.parse'));

  it('looks at the tag, here and on GitHub, before it builds or uploads', () => {
    const check = main.indexOf('checkReadyToRelease(`v${version}`)');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(main.indexOf('assembleRelease'));
    expect(check).toBeLessThan(main.indexOf('r2 object put'));
    expect(script).toMatch(/function checkReadyToRelease\(tag\) \{[^]*?checkTagFree\(tag, head\);[^]*?\n\}/);
    expect(script).toMatch(/function checkTagFree\(tag, head\) \{[^]*?localTagCommit\(tag\)[^]*?ls-remote[^]*?\n\}/);
  });

  it('checks the record of the build before the tag of --github-only and before every upload', () => {
    const githubOnly = main.slice(main.indexOf('if (githubOnly) {'), main.indexOf('process.exit(0)'));
    expect(githubOnly.indexOf('checkBuiltFromHead(')).toBeGreaterThan(0);
    expect(githubOnly.indexOf('checkBuiltFromHead(')).toBeLessThan(githubOnly.indexOf('publishGithub('));
    const rest = main.slice(main.indexOf('process.exit(0)'));
    expect(rest.indexOf('checkBuiltFromHead(')).toBeGreaterThan(0);
    expect(rest.indexOf('checkBuiltFromHead(')).toBeLessThan(rest.indexOf('r2 object put'));
  });
});
