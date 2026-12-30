// Tag input with removable chips and existing-tag suggestions (iCalendar CATEGORIES).
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { Tag, X } from 'lucide-react';
import { useT } from '@/i18n';
import { useData } from '@/store/data';
import { addTags, existingTags, MAX_TAG_LENGTH, MAX_TAGS, suggestTags } from '@/daybook/tags';
import { SuggestionList, useSuggestionKeys, type SuggestionItem } from '@/daybook/Suggestions';
import { SWITCH_HIT } from './Controls';

export interface TagFieldProps {
  value: string[];
  onChange: (tags: string[]) => void;
  label: string;
  placeholder: string;
  /** Exposes a synchronous flush of uncommitted text for a Save button outside <form>. */
  flushRef?: MutableRefObject<(() => void) | null>;
  /** Reports whether there is uncommitted non-blank text typed in the field (for dirty checks). */
  onDraftChange?: (hasText: boolean) => void;
}

function submitForm(form: HTMLFormElement | null) {
  if (!form) return;
  if (typeof form.requestSubmit === 'function') form.requestSubmit();
  else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

export function TagField({ value, onChange, label, placeholder, flushRef, onDraftChange }: TagFieldProps) {
  const t = useT();
  const [input, setInput] = useState('');
  const [focused, setFocused] = useState(false);
  const [suggesting, setSuggesting] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  // Kept in sync with state so blur + Save in the same tick never double-commits or reads stale text.
  const inputTextRef = useRef('');
  const valueRef = useRef(value);
  valueRef.current = value;
  // Tracks a committed value that React has not yet rendered back into `value`, so a submit right after blur waits one tick.
  const pendingValueRef = useRef<string[] | null>(null);
  if (pendingValueRef.current === value) pendingValueRef.current = null;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onDraftRef = useRef(onDraftChange);
  onDraftRef.current = onDraftChange;
  const lastDraftRef = useRef(false);

  const updateInput = (next: string) => {
    inputTextRef.current = next;
    setInput(next);
    const hasDraft = next.trim().length > 0;
    if (hasDraft !== lastDraftRef.current) {
      lastDraftRef.current = hasDraft;
      onDraftRef.current?.(hasDraft);
    }
  };

  /** Turns `raw` (default: current input text) into tags and leaves `tail` in the field. True when tags changed. */
  const commit = (raw = inputTextRef.current, tail = ''): boolean => {
    if (raw === inputTextRef.current || tail !== inputTextRef.current) updateInput(tail);
    if (!raw.trim()) return false;
    const { tags, changed } = addTags(valueRef.current, raw);
    if (!changed) return false;
    valueRef.current = tags;
    pendingValueRef.current = tags;
    onChangeRef.current(tags);
    return true;
  };

  const commitRef = useRef(commit);
  commitRef.current = commit;

  if (flushRef) flushRef.current = () => void commitRef.current();

  useEffect(() => {
    if (!flushRef) return;
    return () => {
      flushRef.current = null;
    };
  }, [flushRef]);

  // Flush any half-typed tag when the surrounding <form> submits directly.
  useEffect(() => {
    const form = inputRef.current?.form;
    if (!form) return;
    const onSubmit = (e: SubmitEvent) => {
      const committed = commitRef.current();
      if (!committed && pendingValueRef.current === null) return;
      // Waits for the new tags to be drawn, and once only: a submit is never held back for good.
      if (!committed) pendingValueRef.current = null;
      e.preventDefault();
      e.stopImmediatePropagation();
      setTimeout(() => submitForm(form), 0);
    };
    form.addEventListener('submit', onSubmit, true);
    return () => form.removeEventListener('submit', onSubmit, true);
  }, []);

  // Existing tags are only read and ranked while this field has focus, never on every render.
  const objects = useData((s) => (focused ? s.objects : null));
  const known = useMemo(() => (objects ? existingTags(objects) : []), [objects]);
  const suggestions = useMemo(() => suggestTags(input, known, value), [input, known, value]);
  const items: SuggestionItem[] = useMemo(
    () => suggestions.map((tag) => ({ key: tag, title: tag, icon: <Tag size={14} /> })),
    [suggestions],
  );
  const suggestionsOpen = focused && suggesting && input.trim().length > 0 && items.length > 0;
  const pickSuggestion = (tag: string) => {
    updateInput('');
    setSuggesting(false);
    // Add the picked tag directly so an existing tag containing an escaped comma stays intact.
    const clean = tag.trim().slice(0, MAX_TAG_LENGTH).trim();
    if (!clean || valueRef.current.length >= MAX_TAGS) return;
    if (valueRef.current.some((x) => x.toLowerCase() === clean.toLowerCase())) return;
    const next = [...valueRef.current, clean];
    valueRef.current = next;
    pendingValueRef.current = next;
    onChangeRef.current(next);
  };
  const suggestionKeys = useSuggestionKeys(items, suggestionsOpen, pickSuggestion, () => setSuggesting(false));

  const removeAt = (index: number) => {
    const next = valueRef.current.filter((_, i) => i !== index);
    valueRef.current = next;
    pendingValueRef.current = next;
    onChangeRef.current(next);
  };

  return (
    <div
      className="field relative flex flex-wrap items-center gap-1.5 py-1"
      onClick={(e) => {
        if (e.target === e.currentTarget) inputRef.current?.focus();
      }}
    >
      {value.map((tag, i) => (
        <span key={`${tag}-${i}`} className="bg-bg-strong flex max-w-full items-center gap-1 rounded-full py-0.5 pr-1 pl-2.5 text-[0.8125rem]">
          <span className="min-w-0 break-all">{tag}</span>
          <button
            type="button"
            aria-label={t('editor.removeTag', { tag })}
            className={`hover:bg-border relative shrink-0 rounded-full p-0.5 ${SWITCH_HIT}`}
            onClick={(e) => {
              removeAt(i);
              // Return focus to the field on keyboard removal; leave soft keyboard alone for taps.
              if (e.detail === 0) inputRef.current?.focus();
            }}
          >
            <X size={12} aria-hidden />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        type="text"
        className="field-plain min-w-[7rem] flex-1 py-0.5"
        value={input}
        placeholder={value.length ? '' : placeholder}
        aria-label={label}
        autoComplete="off"
        autoCapitalize="none"
        {...suggestionKeys.inputProps}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          commit();
          setFocused(false);
          setSuggesting(false);
        }}
        onPaste={(e) => {
          const text = e.clipboardData?.getData('text') ?? '';
          if (!text.includes(',')) return;
          e.preventDefault();
          const el = e.currentTarget;
          const start = el.selectionStart ?? input.length;
          const end = el.selectionEnd ?? input.length;
          const combined = input.slice(0, start) + text + input.slice(end);
          commit(combined, '');
          setSuggesting(false);
        }}
        onChange={(e) => {
          const next = e.target.value;
          if (next.includes(',')) {
            const parts = next.split(',');
            const tail = parts.pop() ?? '';
            commit(parts.join(','), tail);
            setSuggesting(tail.trim().length > 0);
            return;
          }
          updateInput(next);
          setSuggesting(true);
        }}
        onKeyDown={(e) => {
          // A phone's keyboard may still hold the word when its Enter is pressed; one that picks a character (229) is not Enter.
          if (e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 13) return;
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && inputTextRef.current.trim()) {
            e.preventDefault();
            e.stopPropagation();
            const form = e.currentTarget.form;
            commit();
            setSuggesting(false);
            setTimeout(() => submitForm(form), 0);
            return;
          }
          if (suggestionKeys.onKeyDown(e)) return;
          if (e.key === ',') {
            e.preventDefault();
            commit();
            setSuggesting(false);
          } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
            if (inputTextRef.current.trim()) {
              e.preventDefault();
              commit();
              setSuggesting(false);
            } else if (inputTextRef.current) {
              updateInput('');
            }
          } else if (e.key === 'Backspace' && !inputTextRef.current && valueRef.current.length) {
            removeAt(valueRef.current.length - 1);
          }
        }}
      />
      <SuggestionList
        items={items}
        open={suggestionsOpen}
        onPick={pickSuggestion}
        onClose={() => setSuggesting(false)}
        listId={suggestionKeys.listId}
        active={suggestionKeys.active}
        setActive={suggestionKeys.setActive}
      />
    </div>
  );
}
