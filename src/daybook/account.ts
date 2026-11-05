// Daybook: the Fastmail account whose login the server keeps.
//
// On a Daybook server there is no welcome screen. The first time the app runs
// it asks the server which Fastmail login it holds and adds that account
// through the proxy, with no password in the browser.
import { useApp } from '@/store/app';
import { fillDefaultCalendars, useData, type Account } from '@/store/data';
import { daybookApi } from './api';
import { daybookMode } from './mode';

export type ManagedAccountResult = 'exists' | 'added' | 'offline' | 'no-fastmail';

export function managedAccount(): Account | undefined {
  return useData.getState().accounts.find((a) => a.managed);
}

function finishOnboarding() {
  const app = useApp.getState();
  if (!app.onboarded) app.setOnboarded('caldav');
  else if (app.storageMode !== 'caldav') app.setStorageMode('caldav');
  fillDefaultCalendars();
}

let running: Promise<ManagedAccountResult> | null = null;

/** Adds the managed Fastmail account if this browser has none yet. Ends the first run either way. */
export function ensureManagedAccount(): Promise<ManagedAccountResult> {
  running ??= (async (): Promise<ManagedAccountResult> => {
    try {
      if (managedAccount()) return 'exists';
      if (daybookMode().offline) return 'offline';
      const status = await daybookApi.fastmail();
      if (status.source === 'none' || !status.username) return 'no-fastmail';
      await useData.getState().addCalDavAccount({
        name: 'Fastmail',
        serverUrl: `${status.origin}/dav/`,
        username: status.username,
        password: '',
        useProxy: true,
        managed: true,
      });
      return 'added';
    } finally {
      finishOnboarding();
    }
  })().finally(() => {
    running = null;
  });
  return running;
}

/** After the server's Fastmail login changed: a sync it stopped starts again. */
export function noteManagedLoginChanged(): void {
  const account = managedAccount();
  if (!account) return;
  useData.getState().updateAccount(account.id, { managedRevision: (account.managedRevision ?? 0) + 1, error: undefined, errorCode: undefined });
}
