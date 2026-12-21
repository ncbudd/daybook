/** The published version from latest.json's status and text; null for 404 (a first release); throws on anything it cannot be sure of. */
export function publishedVersion(status: number, text: string): { versionCode: number; versionName: string } | null;
/** The contents of out/build.json. */
export function buildRecord(build: { commit: string; sha256: string; clean: boolean }): string;
/** Throws unless out/build.json (`text`, null when missing) ties the APK to `head`; returns that commit. */
export function checkBuildRecord(text: string | null, build: { file: string; sha256: string; head: string; allowDirty?: boolean }): string;
