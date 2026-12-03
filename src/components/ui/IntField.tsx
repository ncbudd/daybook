import { useEffect, useState, type InputHTMLAttributes } from 'react';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type' | 'min' | 'max'> & {
  value: number;
  min: number;
  max?: number;
  onChange: (n: number) => void;
};

/**
 * A whole-number box that can be emptied while typing. A plain controlled
 * number input that turns "" back into the minimum puts the old digit straight
 * back, so the 1 in "Every 1 week" could never be replaced with a 2. Here the
 * typed text is kept as is; a valid number is passed on as it is typed, and
 * leaving the box puts back the last valid value.
 */
export function IntField({ value, min, max, onChange, onBlur, ...rest }: Props) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    // Follow outside changes, but not while the typed text already means this value.
    setText((cur) => (parse(cur, min, max) === value ? cur : String(value)));
  }, [value, min, max]);

  return (
    <input
      {...rest}
      type="number"
      inputMode="numeric"
      step={1}
      min={min}
      max={max}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = parse(e.target.value, min, max);
        if (n !== undefined && n !== value) onChange(n);
      }}
      onBlur={(e) => {
        setText(String(value));
        onBlur?.(e);
      }}
    />
  );
}

function parse(s: string, min: number, max?: number): number | undefined {
  if (s.trim() === '') return undefined;
  const n = Number(s);
  if (!Number.isFinite(n)) return undefined;
  const i = Math.trunc(n);
  if (i < min) return undefined;
  return max !== undefined ? Math.min(max, i) : i;
}
