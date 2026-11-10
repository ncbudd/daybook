// Daybook: what the event popover adds for the event tools: the More menu's
// "Move to calendar…", "Duplicate to tomorrow / next week" and "Save as
// template" (src/daybook/eventActions.ts), and the travel time line.
import { BookmarkPlus, CalendarClock, CalendarPlus, Car, FolderInput } from 'lucide-react';
import type { TFunction } from '@/i18n';
import type { Formatter } from '@/hooks/useFormat';
import type { Occurrence } from '@/lib/ical/types';
import { IconRow } from '@/components/ui/Controls';
import type { MenuItem } from '@/components/ui/Menu';
import { duplicateTo, openMoveToCalendar, saveAsTemplate } from '@/daybook/eventActions';

/** The More menu's event tools; moving needs a calendar that can be written to. */
export function eventToolItems(occ: Occurrence, t: TFunction, opts: { readOnly: boolean }): MenuItem[] {
  return [
    ...(opts.readOnly ? [] : [{ label: t('event.moveToCalendar'), icon: <FolderInput size={16} />, onSelect: () => openMoveToCalendar(occ) }]),
    { label: t('event.duplicateTomorrow'), icon: <CalendarPlus size={16} />, onSelect: () => void duplicateTo(occ, 1) },
    { label: t('event.duplicateNextWeek'), icon: <CalendarClock size={16} />, onSelect: () => void duplicateTo(occ, 7) },
    { label: t('template.save'), icon: <BookmarkPlus size={16} />, onSelect: () => void saveAsTemplate(occ) },
  ];
}

/** "30 min travel · leave at 5:30 PM", for an event with a travel time. */
export function TravelLine({ minutes, start, t, fmt }: { minutes: number | undefined; start: Date; t: TFunction; fmt: Formatter }) {
  if (!minutes) return null;
  return (
    <IconRow icon={<Car size={18} />} align="text">
      {t('travel.leaveAt', { n: minutes, time: fmt.time(new Date(start.getTime() - minutes * 60000)) })}
    </IconRow>
  );
}
