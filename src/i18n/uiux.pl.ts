import type { uiuxEn } from './uiux.en';

// Not translated yet: English text, so that Polish shows the same words as English.
export const uiuxPl: Record<keyof typeof uiuxEn, string> = {
  'alarm.persistent': 'Persistent notification',
  'alarm.persistent.event': 'Stays until you dismiss it, even after a swipe or a restart',
  'alarm.persistent.task': 'Stays until the task is done, even after a swipe or a restart',
  'alarm.persistent.needAlarm': 'Add a notification first',
  'alarm.unitLabel': 'Unit',
  'alarm.atDue': 'At due time',
  'event.participant': 'Participant',
  'search.range': 'Searching every year that is synced. A repeating event shows its next date.',
  'tasks.subtasksAfterSave': 'Subtasks can be added once the task is saved',
};
