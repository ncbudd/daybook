// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { UpdateCard, UpdateDot, useAvailableUpdate } from './UpdateUi';
import type { UpdateInfo } from './appUpdate';

const info: UpdateInfo = { available: true, installedCode: 8, installedName: '1.0.8', versionCode: 9, versionName: '1.0.9', notes: '', url: 'https://updates.ncbudd.org/daybook/Daybook-1.0.9.apk', sha256: 'x', size: 12 * 1024 * 1024 };

afterEach(() => useAvailableUpdate.setState({ info: null }));

describe('the signs of a waiting update', () => {
  it('show while an update is waiting, and not otherwise', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(<><UpdateDot /><UpdateCard /></>));
    expect(host.textContent).toBe('');
    act(() => useAvailableUpdate.setState({ info }));
    expect(host.querySelector('[data-update]')).not.toBeNull();
    expect(host.textContent).toContain('Daybook 1.0.9 · 12.0 MB');
    act(() => root.unmount());
  });
});
