// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTaskIcs, emptyTask, readTask } from '@/lib/ical/tasks';
import { parseObject } from '@/lib/ical/parse';
import { useData, type Calendar } from '@/store/data';
import { useSettings } from '@/store/settings';
import { useUi } from '@/store/ui';
import { TaskEditor } from './TaskEditor';

let root: Root | null = null;
const realApplyOps = useData.getState().applyOps;

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
  });
  Element.prototype.checkVisibility = () => true;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  useSettings.setState({});
  useUi.setState({ taskEditor: null, confirmPrompt: null });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  useUi.setState({ taskEditor: null, confirmPrompt: null });
  useData.setState({ calendars: [], objects: {}, applyOps: realApplyOps });
  document.body.innerHTML = '';
});

function makeRaw(calendarId: string, uid: string, title: string, parentUid?: string) {
  const ics = createTaskIcs(emptyTask({ uid, title, parentUid }));
  return { url: `https://x.test/${calendarId}/${uid}.ics`, etag: '"1"', calendarId, data: ics };
}

function changeSelect(el: HTMLSelectElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('TaskEditor storedIn subtasks and parentUid', () => {
  it('uses storedList for subtask read-only checks even when another list is picked in the form', () => {
    const roList: Calendar = { id: 'ro', accountId: 'a', name: 'Shared', color: '#888888', components: ['VTODO'], readOnly: true, visible: true, order: 0 };
    const rwList: Calendar = { id: 'rw', accountId: 'a', name: 'Personal', color: '#0a7268', components: ['VTODO'], readOnly: false, visible: true, order: 1 };
    const parentRaw = makeRaw('ro', 'p1', 'Main task');
    const subRaw = makeRaw('ro', 's1', 'Sub task', 'p1');
    const parsedParent = readTask(parseObject(parentRaw)!)!;

    useData.setState({
      calendars: [roList, rwList],
      objects: { ro: { [parentRaw.url]: parentRaw, [subRaw.url]: subRaw }, rw: {} },
    });
    useUi.setState({ taskEditor: { mode: 'edit', calendarId: 'ro', objectUrl: parentRaw.url, data: parsedParent } });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    act(() => root!.render(h(TaskEditor)));

    // Switch target list in the dropdown to writable 'rw'.
    changeSelect(document.querySelector<HTMLSelectElement>('select[aria-label="List"]')!, 'rw');
    // Subtasks still live in read-only 'ro', so "Add subtask" input must NOT appear.
    expect(document.querySelector('input[aria-label="Add subtask"]')).toBeNull();
  });

  it('clears parentUid when switching to a task list that does not contain that parent', async () => {
    const listA: Calendar = { id: 'a', accountId: 'acc', name: 'Work', color: '#0a7268', components: ['VTODO'], readOnly: false, visible: true, order: 0 };
    const listB: Calendar = { id: 'b', accountId: 'acc', name: 'Home', color: '#2d772a', components: ['VTODO'], readOnly: false, visible: true, order: 1 };
    const parentRaw = makeRaw('a', 'parent-1', 'Project');
    const childRaw = makeRaw('a', 'child-1', 'Step 1', 'parent-1');
    const parsedChild = readTask(parseObject(childRaw)!)!;

    const writes: unknown[] = [];
    useData.setState({
      calendars: [listA, listB],
      objects: { a: { [parentRaw.url]: parentRaw, [childRaw.url]: childRaw }, b: {} },
      applyOps: vi.fn(async (ops) => {
        writes.push(ops);
        return ops.map(() => 'https://x.test/b/child-1.ics');
      }),
    });
    useUi.setState({ taskEditor: { mode: 'edit', calendarId: 'a', objectUrl: childRaw.url, data: parsedChild } });
    root = createRoot(document.body.appendChild(document.createElement('div')));
    act(() => root!.render(h(TaskEditor)));

    const parentSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Subtask of"]')!;
    expect(parentSelect.value).toBe('parent-1');

    // Switch task list to 'b' where 'parent-1' does not exist.
    changeSelect(document.querySelector<HTMLSelectElement>('select[aria-label="List"]')!, 'b');
    const saveBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;
    await act(async () => saveBtn.click());

    const allOps = (writes as { type: string; data?: string }[][]).flat();
    const createOp = allOps.find((op) => op.type === 'create')!;
    expect(createOp).toBeDefined();
    expect(createOp.data).not.toContain('RELATED-TO');
  });
});
