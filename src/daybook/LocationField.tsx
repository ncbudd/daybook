// Daybook: the Where field with suggestions: places used before and contacts'
// addresses first (on the device, offline too), then OpenStreetMap addresses.
// Picking one puts its full address in, so a map app (Android Auto) can drive there.
import { useEffect, useMemo, useRef, useState } from 'react';
import { BookUser, History, MapPin } from 'lucide-react';
import { FIELD_REFRESH_MS, loadContacts, suggestLocalPlaces, useContacts, type PlaceSuggestion } from './contacts';
import { searchPlaces } from './places';
import { SuggestionList, useSuggestionKeys, type SuggestionItem } from './Suggestions';

const ICONS = { history: <History size={14} />, contact: <BookUser size={14} />, search: <MapPin size={14} /> };

export function LocationField({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  const contacts = useContacts((s) => s.contacts);
  const [focused, setFocused] = useState(false);
  const [typed, setTyped] = useState(false);
  const [found, setFound] = useState<PlaceSuggestion[]>([]);
  const [searching, setSearching] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const abort = useRef<AbortController | null>(null);

  const local = useMemo(() => (focused && typed ? suggestLocalPlaces(value, contacts) : []), [focused, typed, value, contacts]);

  // The search waits for a pause in the typing and drops answers that came too late.
  useEffect(() => {
    clearTimeout(timer.current);
    abort.current?.abort();
    if (!focused || !typed || value.trim().length < 3) {
      setFound([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    timer.current = setTimeout(() => {
      const ctl = new AbortController();
      abort.current = ctl;
      // Exact addresses come in first (a fraction of a second), map results after.
      void searchPlaces(value, ctl.signal, (r) => {
        if (!ctl.signal.aborted) setFound(r);
      }).finally(() => {
        if (!ctl.signal.aborted) setSearching(false);
      });
    }, 250);
    return () => {
      clearTimeout(timer.current);
      abort.current?.abort();
    };
  }, [value, focused, typed]);

  const all = useMemo(() => {
    const seen = new Set(local.map((l) => l.value.toLowerCase()));
    return [...local, ...found.filter((f) => !seen.has(f.value.toLowerCase()))].slice(0, 9);
  }, [local, found]);
  const items: SuggestionItem[] = all.map((s, i) => ({ key: String(i), title: s.title, detail: s.detail, icon: ICONS[s.source] }));
  const open = focused && typed && (items.length > 0 || searching);
  const pick = (key: string) => {
    const s = all[Number(key)];
    if (!s) return;
    onChange(s.value);
    setTyped(false);
  };
  const close = () => setTyped(false);
  const keys = useSuggestionKeys(items, open, pick, close);

  return (
    <div className="relative">
      <input
        className="field"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setTyped(true);
        }}
        onFocus={() => {
          setFocused(true);
          // Refreshes the contacts when they are due (cheap otherwise).
          void loadContacts(false, FIELD_REFRESH_MS);
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => void keys.onKeyDown(e)}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        {...keys.inputProps}
      />
      <SuggestionList
        items={items}
        open={open}
        onPick={pick}
        onClose={close}
        listId={keys.listId}
        active={keys.active}
        setActive={keys.setActive}
        footer={searching ? 'Searching addresses…' : found.length ? 'Addresses: US Census Bureau, © OpenStreetMap contributors' : undefined}
      />
    </div>
  );
}
