import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, migrateSettings, SETTINGS_VERSION } from './settings';

describe('settings for task lists, working hours, birthdays and weather', () => {
  it('start with safe defaults: Today, sorted by date, the day ending at 6 PM, weather off', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ tasksSmartList: 'today', tasksSort: 'date', dayEndHour: 18, weatherEnabled: false, weatherUnit: 'auto' });
    expect(DEFAULT_SETTINGS.weatherPlace).toBeUndefined();
    expect(DEFAULT_SETTINGS.dayEndHour).toBeGreaterThan(DEFAULT_SETTINGS.dayStartHour);
  });

  it('leave an existing user\'s settings as they were, adding nothing to what they stored', () => {
    const stored = { themeMode: 'fixed', theme: 'hearth', dayStartHour: 8, weekStartsOn: 0, showCompletedTasks: true, defaultView: 'agenda' };
    expect(migrateSettings(stored, SETTINGS_VERSION)).toEqual(stored);
    const migrated = migrateSettings({ ...stored, tasksSmartList: 'done', weatherEnabled: true, weatherPlace: { name: 'Tampa', lat: 27.95, lon: -82.46 } }, SETTINGS_VERSION);
    expect(migrated).toMatchObject({ tasksSmartList: 'done', weatherEnabled: true, weatherPlace: { name: 'Tampa', lat: 27.95, lon: -82.46 } });
  });
});
