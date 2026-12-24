// Daybook: Settings > General > Event templates (src/daybook/templates.ts):
// each template's name, which can be changed in place, and a way to delete
// it (with Undo). Saving one is in an event's More menu.
import { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useT } from '@/i18n';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { IconButton } from '@/components/ui/Button';
import { SettingGroup } from '@/components/ui/Controls';
import { TemplateSummary } from '@/daybook/EventToolDialogs';
import { currentTemplates, deleteTemplate, renameTemplate, saveTemplates, templatesOf, type EventTemplate } from '@/daybook/templates';

export function TemplatesGroup() {
  const t = useT();
  const stored = useSettings((s) => s.eventTemplates);
  const templates = templatesOf(stored);
  return (
    <SettingGroup title={t('template.group')}>
      <p className="text-text-weak pt-1 pb-2 text-[0.8125rem]">{t('template.groupHint')}</p>
      {templates.length === 0 ? (
        <p className="text-text-hint pb-2 text-[0.8125rem]">{t('template.none')}</p>
      ) : (
        <ul>
          {templates.map((tpl) => (
            <TemplateRow key={tpl.id} tpl={tpl} />
          ))}
        </ul>
      )}
    </SettingGroup>
  );
}

function TemplateRow({ tpl }: { tpl: EventTemplate }) {
  const t = useT();
  // The name being typed; otherwise the saved one shows, also when it changes elsewhere.
  const [draft, setDraft] = useState<string | null>(null);
  const typed = useRef<string | null>(null);
  const edit = (name: string | null) => {
    typed.current = name;
    setDraft(name);
  };
  const commit = () => {
    const name = typed.current;
    edit(null);
    const saved = currentTemplates().find((x) => x.id === tpl.id);
    if (name !== null && saved && name.trim() !== saved.name) renameTemplate(tpl.id, name);
  };
  // Settings closed while typing: what was typed is kept.
  useEffect(() => commit, []); // eslint-disable-line react-hooks/exhaustive-deps
  const remove = () => {
    const before = currentTemplates();
    deleteTemplate(tpl.id);
    useUi.getState().toast(t('template.deleted'), 'success', { label: t('toast.undo'), run: () => saveTemplates(before) });
  };
  return (
    <li className="border-border-weak flex items-start gap-2 border-b py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <input
          className="field w-full font-semibold"
          value={draft ?? tpl.name}
          maxLength={200}
          aria-label={t('template.rename')}
          onChange={(e) => edit(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              // The name as it was; Settings stays open.
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopPropagation();
              edit(null);
            }
          }}
        />
        <div className="mt-1 px-0.5">
          <TemplateSummary tpl={tpl} />
        </div>
      </div>
      <IconButton label={`${t('template.delete')}: ${tpl.name}`} onClick={remove}>
        <Trash2 size={18} />
      </IconButton>
    </li>
  );
}
