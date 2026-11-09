// Daybook: an editor with changes asks before they are thrown away, whether
// it is closed with Escape, Cancel, a tap on the backdrop or the back button.
import { useRef } from 'react';
import { t } from '@/i18n';
import { useUi } from '@/store/ui';

/** Returns the editor's close: straight away when nothing changed, else after a "Discard changes?" yes. */
export function useDiscardGuard(dirty: boolean, close: () => void): () => Promise<void> {
  const state = useRef({ dirty, close, asking: false });
  state.current.dirty = dirty;
  state.current.close = close;
  return async () => {
    const s = state.current;
    if (!s.dirty) return s.close();
    // Pressed twice, or another question is open: one prompt at a time.
    if (s.asking || useUi.getState().confirmPrompt) return;
    s.asking = true;
    try {
      const ok = await useUi.getState().confirm({ title: t('editor.discard.title'), message: t('editor.discard.body'), confirmLabel: t('editor.discard.confirm'), danger: true });
      if (ok) s.close();
    } finally {
      s.asking = false;
    }
  };
}
