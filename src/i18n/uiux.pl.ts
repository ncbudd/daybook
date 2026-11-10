import type { uiuxEn } from './uiux.en';

// Not translated yet: English text, so that Polish shows the same words as English.
export const uiuxPl: Record<keyof typeof uiuxEn, string> = {
  'alarm.persistent': 'Persistent notification',
  'alarm.persistent.event': 'Stays until you dismiss it, even after a swipe or a restart',
  'alarm.persistent.task': 'Stays until the task is done, even after a swipe or a restart',
  'alarm.persistent.needAlarm': 'Add a notification first',
  'alarm.unitLabel': 'Unit',
  'event.participant': 'Participant',
  'search.range': 'Searching 2 years back and 3 years ahead',
  'tasks.subtasksAfterSave': 'Subtasks can be added once the task is saved',
};
