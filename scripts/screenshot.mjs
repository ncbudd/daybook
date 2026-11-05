// Captures the README's screenshots of Daybook from the running dev server,
// with its sample data (never your own calendar).
//
//   npm run dev                      # or any running dev server
//   node scripts/screenshot.mjs [baseUrl] [outDir]
//   ONLY=week-hearth,mobile-week node scripts/screenshot.mjs http://localhost:5173 docs/images
//
// Needs the dev server, not a production build: the sample data comes from
// window.__calendarSeed, which only dev builds have. Requests to any origin but
// the app's are blocked, so nothing reaches a real server. Uses the installed
// Chrome (CHROME_PATH names another Chromium).
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.argv[2] ?? 'http://localhost:5173';
const out = process.argv[3] ?? 'docs/images';
const origin = new URL(base).origin;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });

/** A laptop, and a phone: 390 x 844 CSS pixels with a touch screen and no keyboard. */
const LAPTOP = { width: 1440, height: 900, scale: 1 };
const PHONE = { width: 390, height: 844, scale: 2, touch: true };

async function shoot(name, { width, height, scale = 1, touch = false, theme = 'hearth', view = 'week', settings = {}, setup }) {
  const context = await browser.newContext({
    // Notifications allowed, as on a set-up device: no banner asking for them.
    permissions: ['notifications'],
    viewport: { width, height },
    locale: 'en-US',
    deviceScaleFactor: scale,
    ...(touch ? { isMobile: true, hasTouch: true } : {}),
  });
  await context.route((url) => url.origin !== origin, (route) => route.abort());
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error(`[${name}] page error:`, e.message));
  await page.addInitScript(
    ([theme, view, extra]) => {
      const state = { themeMode: 'fixed', theme, defaultView: view, language: 'en', timeFormat: '12h', dayStartHour: 8, myEmails: 'me@example.com', ...extra };
      // The version the app stores (SETTINGS_VERSION), so nothing is migrated on load.
      localStorage.setItem('calendar.settings', JSON.stringify({ state, version: 5 }));
      if (localStorage.getItem('calendar.app') === null) {
        localStorage.setItem('calendar.app', JSON.stringify({ state: { onboarded: true, storageMode: 'local' }, version: 1 }));
      }
    },
    [theme, view, settings],
  );
  try {
    await page.goto(base);
    await page.waitForFunction(() => '__calendarSeed' in window);
    await page.evaluate(async () => {
      if (!localStorage.getItem('seeded')) {
        await window.__calendarSeed();
        localStorage.setItem('seeded', '1');
      }
    });
    await page.waitForTimeout(600);
    for (const close of await page.locator('[data-toast]').getByRole('button', { name: 'Close' }).all()) await close.click().catch(() => {});
    if (setup) await setup(page);
    await page.waitForTimeout(500);
    writeFileSync(`${out}/${name}.png`, await page.screenshot());
    console.log('saved', name);
  } finally {
    await context.close();
  }
}

const tapOrClick = async (locator, touch) => (touch ? locator.tap() : locator.click());

const only = process.env.ONLY?.split(',');
const shots = {
  'week-hearth': { ...LAPTOP, settings: { tasksPanelOpen: true } },
  'week-lamplight': { ...LAPTOP, theme: 'lamplight' },
  'month-evergreen': { ...LAPTOP, theme: 'evergreen', view: 'month' },
  'event-popover': { ...LAPTOP, setup: (p) => p.locator('[data-occ]').nth(2).click() },
  'task-card': { ...LAPTOP, setup: (p) => p.locator('[data-task]').first().click() },
  'quick-create': { ...LAPTOP, setup: (p) => p.keyboard.press('n') },
  'settings-appearance': {
    ...LAPTOP,
    setup: async (p) => {
      await p.keyboard.press('s');
      await p.getByRole('button', { name: 'Appearance' }).click();
    },
  },
  'mobile-week': { ...PHONE },
  'mobile-agenda-lamplight': { ...PHONE, theme: 'lamplight', view: 'agenda' },
  'mobile-month': { ...PHONE, view: 'month' },
  'mobile-task-card': { ...PHONE, setup: (p) => tapOrClick(p.locator('[data-task]').first(), true) },
};

for (const [name, options] of Object.entries(shots)) {
  if (only && !only.includes(name)) continue;
  await shoot(name, options);
}
await browser.close();
