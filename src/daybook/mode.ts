// Daybook: what the sign-in (Gate.tsx) found, for the app once it runs.

export interface DaybookMode {
  /** The server has Daybook's sign-in. */
  enabled: boolean;
  /** Started from this device's own copy, without the server. */
  offline: boolean;
}

let mode: DaybookMode = { enabled: false, offline: false };

export function setDaybookMode(next: DaybookMode): void {
  mode = next;
}

export function daybookMode(): DaybookMode {
  return mode;
}

const NOTICE_KEY = 'daybook.notice';

/** A line to show once the app is up (a recovery code was used). Kept for this tab only. */
export function setStartNotice(text: string): void {
  try {
    sessionStorage.setItem(NOTICE_KEY, text);
  } catch {
    /* not shown then */
  }
}

export function takeStartNotice(): string | null {
  try {
    const text = sessionStorage.getItem(NOTICE_KEY);
    sessionStorage.removeItem(NOTICE_KEY);
    return text;
  } catch {
    return null;
  }
}
