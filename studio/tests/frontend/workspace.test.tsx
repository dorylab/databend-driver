import { expect, test } from 'vitest';
import { appEntry, manifestSchema } from '@getdory/app-protocol';
import source from '../../dory.manifest.json';

test('opening a Databend connection opens the Studio overview', () => {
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
    expect(appEntry('team', connection, { manifest, enabled: true })).toBe('/team/app_demo/apps/overview');
    expect(manifest.workspace.defaultView).toBe('overview');
});

// The driver-only SDK predates the host-side SQL permission checks.
test('hosts without SQL method authorization must reject this package', async () => {
    const legacy = await import('@getdory/driver-protocol');
    expect(legacy.supportsHostVersion(source.minHostVersion, '0.41.3')).toBe(false);
    expect(legacy.manifestSchema.safeParse(source).success).toBe(false);
    expect(source.minHostVersion).toBe('0.45.0');
    expect(manifestSchema.safeParse({ ...source, minHostVersion: '0.44.0' }).success).toBe(false);
});
