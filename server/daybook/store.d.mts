/** A stamp that changes with every write of a file (inode, change time, size); 0 when the file does not exist. */
export type FileStamp = string | 0;

export interface DaybookStore {
  dir: string;
  /** The parsed file, or `fallback` when it does not exist. A damaged file is an error. */
  read<T = unknown>(name: string, fallback?: T | null): Promise<T | null>;
  /** Like `read`, but a damaged file is renamed aside, logged, and counts as missing. For sessions.json; never for auth.json. */
  readOrSetAside<T = unknown>(name: string, fallback?: T | null): Promise<T | null>;
  /** Writes the file atomically and flushes it to the disk; resolves to the stamp of the file it wrote. */
  write(name: string, value: unknown): Promise<FileStamp>;
  encryptionKey(envKey?: string, keyFile?: string, warn?: (line: string) => void): Promise<Buffer>;
  currentKey(envKey?: string, keyFile?: string): Promise<{ key: Buffer; source: 'env' | 'file' | 'data-folder' } | null>;
  changedAt(name: string): Promise<FileStamp>;
}

export function createStore(dir: string): DaybookStore;
