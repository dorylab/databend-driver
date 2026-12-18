import assert from 'node:assert/strict';
import { test } from 'vitest';
import { resolveProjectManifest } from '@getdory/app-protocol';
import definition from '../../dory.manifest.json';

test('the host supplies both workspace views', () => {
    const { workspace } = resolveProjectManifest(definition);
    const current = workspace.views.find((view) => view.id === workspace.defaultView);
    assert.ok(current && 'builtin' in current && current.builtin === 'dory.sql-console');
    assert.equal(workspace.views.length, 2);
});
