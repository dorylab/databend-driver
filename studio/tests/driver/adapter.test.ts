import { test, expect } from 'vitest';
import { manifestSchema } from '@getdory/app-protocol';
import { hello, open } from '../../driver/src/index';
import source from '../../dory.manifest.json';
test('composed sidebar and the host protocol match the adapter', async () => {
    const m = manifestSchema.parse(source);
    if (m.type !== 'datasource') throw Error();
    expect((await hello()).capabilities).toEqual(m.driver.capabilities);
    expect(m.workspace.views.map((v) => ('builtin' in v ? v.builtin : v.id))).toEqual([
        'overview',
        'dory.sql-console',
        'dory.explorer',
        'stage',
        'time-travel',
    ]);
    expect((await hello()).methods).toEqual(m.driver.methods);
    const signal = new AbortController().signal;
    const c = await open({ preview: true, remote: {} }, signal);
    try {
        expect(await c.listTables?.({ database: 'archive' }, signal)).toEqual(['history']);
        expect(await c.scan?.({ database: 'demo', table: 'orders', limit: 50, offset: 50 }, signal)).toMatchObject({
            hasMore: false,
            nextOffset: 73,
        });
    } finally {
        await c.close();
    }
});
