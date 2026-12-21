import { EventPopover } from '@/components/events/EventPopover';
import { QuickCreate } from '@/components/events/QuickCreate';
import { EventEditor } from '@/components/events/EventEditor';
import { TaskEditor } from '@/components/tasks/TaskEditor';
import { SettingsPage } from '@/components/settings/SettingsPage';
import { AccountDialog } from '@/components/settings/AccountDialog';
import { CalendarDialog } from '@/components/settings/CalendarDialog';
import { SubscriptionDialog } from '@/components/settings/SubscriptionDialog';
import { HolidaysDialog } from '@/components/settings/HolidaysDialog';
import { SearchOverlay } from '@/components/SearchOverlay';
import { ShortcutsDialog } from '@/components/ShortcutsDialog';
import { AddFromFileHost } from '@/daybook/AddFromFile';
import { EventToolDialogs } from '@/daybook/EventToolDialogs';

/**
 * The screens and dialogs the calendar opens over itself. They are a file of
 * their own that is loaded once the calendar is on screen (components/Later.tsx),
 * so the first screen does not wait for them. Each shows itself when its
 * store says so: one asked for before this file is there appears with it.
 * Nothing the first screen needs may import from here.
 */
export function LaterScreens() {
  return (
    <>
      <EventPopover />
      <AddFromFileHost />
      <QuickCreate />
      <EventEditor />
      <TaskEditor />
      <SettingsPage />
      <AccountDialog />
      <CalendarDialog />
      <SubscriptionDialog />
      <HolidaysDialog />
      <SearchOverlay />
      <ShortcutsDialog />
      <EventToolDialogs />
    </>
  );
}
