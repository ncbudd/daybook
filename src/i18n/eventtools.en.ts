// English strings of the event tools (Daybook ENH-4, 5, 7, 9, 13): title
// suggestions, search filters, keyboard moves, travel time and templates.
// Spread into `en` and the extra languages; the Polish file repeats the English text.
export const eventToolsEn = {
  // Title suggestions (src/daybook/titleSuggest.ts)
  'suggest.fromPast': 'From your past events',
  'suggest.filled': 'Filled in from your last “{title}”',

  // Search (src/components/SearchOverlay.tsx, src/lib/searchIndex.ts)
  'search.filters': 'Search filters',
  'search.filter.all': 'All',
  'search.filter.events': 'Events',
  'search.filter.tasks': 'Tasks',
  'search.filter.calendar': 'Calendar',
  'search.filter.allCalendars': 'All calendars',
  'search.filter.when': 'When',
  'search.filter.anyTime': 'Any time',
  'search.filter.upcoming': 'Upcoming',
  'search.filter.past': 'Past',
  'search.filter.lastYear': 'Last 12 months',
  'search.filter.custom': 'Between dates',
  'search.filter.from': 'From',
  'search.filter.to': 'To',
  'search.tokens': 'Also: tag:work, in:calendar, before:2024-01-01, after:2019-06-01',
  'search.more': 'Showing the first {n}. Add a word or a filter to narrow it down.',
  'search.repeats': 'Repeats',

  // Keyboard move and resize (src/daybook/keyMove.ts)
  'move.movedTo': 'Moving to {when}',
  'move.endsAt': 'Ends at {time}',
  'shortcuts.moveEvent': 'Move the focused event by 15 minutes / a day',
  'shortcuts.resizeEvent': 'Make the focused event shorter or longer',

  // The event's More menu (src/daybook/eventActions.ts)
  'event.moveToCalendar': 'Move to calendar…',
  'event.moveToCalendarTitle': 'Move to calendar',
  'event.moveSeriesNote': 'Every event of the series moves.',
  'event.movedTo': 'Moved to {calendar}',
  'event.noOtherCalendar': 'There is no other calendar to move it to',
  'event.duplicateTomorrow': 'Duplicate to tomorrow',
  'event.duplicateNextWeek': 'Duplicate to next week',

  // Travel time (src/lib/travel.ts)
  'travel.label': 'Travel time',
  'travel.none': 'No travel time',
  'travel.minutes': '{n} min',
  'travel.custom': 'Custom…',
  'travel.customLabel': 'Travel time in minutes',
  'travel.hint': 'A “Leave now” reminder comes this long before the start',
  'travel.leaveNow': 'Leave now: {title}',
  'travel.leaveAt': '{n} min travel · leave at {time}',

  // Templates (src/daybook/templates.ts)
  'template.save': 'Save as template',
  'template.saved': 'Saved as template “{name}”',
  'template.full': 'Up to {n} templates can be kept; delete one first',
  'template.newFrom': 'New from template…',
  'template.pickTitle': 'New from template',
  'template.none': 'No templates yet. Open an event, then More › Save as template.',
  'template.group': 'Event templates',
  'template.groupHint': 'Kept on this device. New from template is in the new-event menu.',
  'template.rename': 'Rename template',
  'template.delete': 'Delete template',
  'template.deleted': 'Template deleted',
};
