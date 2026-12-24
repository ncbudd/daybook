// Daybook: the "go to date" field above the mini calendar in the header's date
// picker (ENH-3). Type "dec 12", "next fri", "3/14/27" or "tomorrow"; the day
// it means is shown as you type and Enter goes there.
import { useId, useMemo, useState } from 'react';
import { useT } from '@/i18n';
import { useFormat } from '@/hooks/useFormat';
import { parseJumpDate } from '@/lib/dateJump';

export function DateJump({ onGo }: { onGo: (date: Date) => void }) {
  const t = useT();
  const fmt = useFormat();
  const [text, setText] = useState('');
  const [tried, setTried] = useState(false);
  const id = useId();
  const date = useMemo(() => (text.trim() ? parseJumpDate(text, new Date()) : null), [text]);
  const invalid = tried && !!text.trim() && !date;
  const preview = date ? t('dateJump.go', { date: fmt.date(date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) }) : '';

  return (
    <form
      className="mb-2 flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        if (date) onGo(date);
        else setTried(true);
      }}
    >
      <label htmlFor={id} className="sr-only">
        {t('dateJump.label')}
      </label>
      <input
        id={id}
        data-date-jump
        className="field w-full"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setTried(false);
        }}
        placeholder={t('dateJump.placeholder')}
        autoComplete="off"
        enterKeyHint="go"
        aria-invalid={invalid || undefined}
        aria-describedby={`${id}-note`}
      />
      <p id={`${id}-note`} aria-live="polite" className={`min-h-4 px-0.5 text-xs ${text.trim() ? '' : 'kp:hidden'} ${invalid ? 'text-danger' : 'text-text-weak'}`}>
        {invalid ? t('dateJump.invalid') : preview || t('dateJump.hint')}
      </p>
    </form>
  );
}
