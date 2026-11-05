import { useT } from '@/i18n';
import { useDarkTheme } from '@/hooks/useDarkTheme';
import { logoDataUri } from '@/theme/logo';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';

/** The logo by palette, small drawing first: Paper in the light themes, Ink in the dark ones. */
const LOGOS = {
  paper: [logoDataUri({ palette: 'paper', small: true }), logoDataUri({ palette: 'paper', small: false })],
  ink: [logoDataUri({ palette: 'ink', small: true }), logoDataUri({ palette: 'ink', small: false })],
};

/** Sizes from here up show the whole month; below it the small drawing, whose days stay apart. */
const FULL_FROM = 40;

/** The app icon: the same static drawing as the tab icon and the installed app's, on ink in a dark theme. */
export function LogoMark({ size = 28 }: { size?: number }) {
  const dark = useDarkTheme();
  const src = LOGOS[dark ? 'ink' : 'paper'][size >= FULL_FROM ? 1 : 0];
  return <img src={src} width={size} height={size} alt="" className="shrink-0" />;
}

/** Daybook: the logo takes you home: today, in the default view (the week unless changed), with anything open closed. */
export function goHome(): void {
  const ui = useUi.getState();
  ui.closeSettings();
  ui.setSearch(false);
  ui.openPopover(null);
  ui.goTo(new Date(), useSettings.getState().defaultView);
}

export function Logo() {
  const t = useT();
  return (
    <button type="button" onClick={goHome} title="Back to today" className="hover:bg-frame-hover -ml-1.5 flex min-w-0 items-center gap-2.5 rounded-lg px-1.5 py-1">
      <LogoMark />
      <span className="db-serif truncate text-[1.0625rem] font-semibold tracking-tight">{t('app.name')}</span>
    </button>
  );
}
