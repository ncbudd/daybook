// Daybook: the checks of scripts/daybook-publish.mjs that need nothing but
// their arguments. In a file of their own because that script starts to
// publish as soon as it is loaded, so a test cannot import it.

/**
 * The version phones are offered now, from the answer to latest.json: its
 * status and text. Null only for 404, a first release. Everything else throws:
 * taken for "nothing published yet" it would let an older or equal version
 * out, which no phone installs.
 */
export function publishedVersion(status, text) {
  if (status === 404) return null;
  if (status !== 200) throw new Error(`Cannot tell which version is published now: latest.json answered ${status}. Not publishing; try again later.`);
  let live;
  try {
    live = JSON.parse(text);
  } catch {
    live = null;
  }
  if (!Number.isInteger(live?.versionCode) || live.versionCode <= 0) {
    throw new Error('Cannot tell which version is published now: latest.json holds no versionCode. Not publishing; look at the file first.');
  }
  return { versionCode: live.versionCode, versionName: String(live.versionName ?? live.versionCode) };
}

/** The contents of out/build.json: the commit an APK was built from, its SHA-256, and whether the working tree was clean. */
export function buildRecord({ commit, sha256, clean }) {
  return `${JSON.stringify({ commit, sha256, clean }, null, 2)}\n`;
}

/**
 * Throws unless `text` (out/build.json, null when there is none) says that
 * the APK with this SHA-256 was built from `head`, without uncommitted
 * changes unless `allowDirty`. Returns that commit, the one to tag.
 */
export function checkBuildRecord(text, { file, sha256, head, allowDirty = false }) {
  let record = null;
  try {
    record = JSON.parse(text ?? 'null');
  } catch {
    // Handled as a missing one.
  }
  const unknown = 'publish without --no-build or --github-only to build it again (with a higher version, if this one is out already)';
  if (typeof record?.commit !== 'string' || typeof record.sha256 !== 'string') throw new Error(`Nothing says which commit ${file} was built from (no usable out/build.json): ${unknown}.`);
  if (record.sha256 !== sha256) throw new Error(`${file} is not the APK that out/build.json is about (another SHA-256): ${unknown}.`);
  if (record.commit !== head) {
    throw new Error(
      `${file} was built from commit ${record.commit.slice(0, 9)}, but HEAD is ${head.slice(0, 9)}, and the tag must name the code the APK was made from: ` +
        `go back to that commit (git checkout ${record.commit}), or publish HEAD as a new version.`,
    );
  }
  if (record.clean !== true && !allowDirty) throw new Error(`${file} was built with uncommitted changes, so it is not what commit ${head.slice(0, 9)} holds: ${unknown}, or pass --allow-dirty.`);
  return record.commit;
}
