import { test, expect } from 'vitest';
import { manifestSchema } from '@getdory/app-protocol';
import { fixture } from '../../driver/src/preview';
import { hello, open, test as testConnection } from '../../driver/src/index';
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

test('the host transport handles connection checks, Explorer, SQL, Time Travel and Stage uploads', async () => {
    expect(source.driver.httpEndpoint).toBe('endpoint');
    const config = { remote: { endpoint: 'https://bend.fixture.invalid', username: 'tester' } };
    const signal = new AbortController().signal;
    const requests: string[] = [];
    const network = {
        fetch(url: string, init?: RequestInit) {
            expect(new URL(url).origin).toBe(config.remote.endpoint);
            requests.push(new URL(url).pathname);
            return fixture.fetch(url, init);
        },
    };
    await expect(open(config, signal)).rejects.toThrow('DRIVER_INCOMPATIBLE');
    await testConnection(config, signal, network);
    const driver = await open(config, signal, network);
    try {
        expect(await driver.listDatabases?.({}, signal)).toEqual([{ database: 'demo' }, { database: 'archive' }]);
        await driver.executeSql?.({ sql: 'SHOW DATABASES', limit: 10, readOnly: true }, signal);
        const invoke = (method: string, args: Record<string, unknown>) => driver.invoke!({ method, args }, signal);
        expect(await invoke('sqlRead_snapshots', { database: 'demo', table: 'orders', offset: 0 })).toHaveLength(2);
        const { id } = (await invoke('sqlWrite_beginUpload', { stage: '~', name: 'orders.csv', size: 2 })) as { id: string };
        await invoke('sqlWrite_chunk', { id, offset: 0, data: 'MQo=' });
        await expect(invoke('sqlWrite_finishUpload', { id })).resolves.toMatchObject({ path: expect.stringContaining('orders.csv') });
        expect(requests.filter((path) => path === '/v1/query').length).toBeGreaterThanOrEqual(5);
        expect(requests).toContain('/v1/upload_to_stage');
    } finally {
        await driver.close();
    }
});

test('the native SQL path requires the host write flag and custom reads cannot activate it', async () => {
    const statements: string[] = [];
    const signal = new AbortController().signal;
    const driver = await open({ remote: { endpoint: 'https://bend.fixture.invalid', username: 'reader' } }, signal, {
        fetch(url, init) {
            if (init?.body) statements.push(JSON.parse(String(init.body)).sql);
            return fixture.fetch(url, init);
        },
    });
    try {
        statements.length = 0;
        const params = { sql: 'CREATE TABLE approved (id INT)', limit: 10 };
        expect(() => Reflect.apply(driver.executeSql!, driver, [params, signal])).toThrow('SQL_READ_ONLY');
        expect(() => driver.executeSql!({ ...params, readOnly: true }, signal)).toThrow('SQL_READ_ONLY');
        expect(() => driver.executeSql!({ sql: 'SELECT 1; DROP TABLE orders', limit: 10, readOnly: true }, signal)).toThrow(
            'SQL_READ_ONLY',
        );
        await expect(
            driver.invoke!({ method: 'sqlRead_rows', args: { table: 'orders', sql: params.sql, readOnly: false } }, signal),
        ).rejects.toThrow('INVALID_REQUEST');
        expect(statements).toEqual([]);
        await driver.executeSql!({ ...params, readOnly: false }, signal);
        expect(statements).toEqual([params.sql]);
    } finally {
        await driver.close();
    }
});
