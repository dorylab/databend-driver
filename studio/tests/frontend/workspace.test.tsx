import { expect, test } from 'vitest';
import { appEntry, manifestSchema } from '@getdory/app-protocol';
import source from '../../dory.manifest.json';

test('opening a Databend connection goes straight to the host Explorer', () => {
    const manifest = manifestSchema.parse(source);
    if (manifest.type !== 'datasource') throw Error();
    const connection = {
        id: 'app_demo',
        appId: manifest.id,
        appName: manifest.name,
        driverId: manifest.driver.id,
        name: 'Demo',
        configVersion: 1,
    };
    expect(appEntry('team', connection, { manifest, enabled: true })).toBe('/team/app_demo/explorer');
    expect(manifest.workspace.views.every((view) => 'builtin' in view)).toBe(true);
});
