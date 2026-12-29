import { randomUUID } from 'node:crypto';
import type { DriverNetwork } from '@getdory/app-protocol';
import type { TableResult } from '@getdory/app-protocol/driver';
import { expect, test } from 'vitest';
import { open } from '../../driver/src/index';
import { workbench } from '../../driver/src/studio';
import { fixture } from '../../driver/src/preview';
import manifest from '../../dory.manifest.json';

const config = { remote: { endpoint: 'https://preview.invalid', username: 'viewer', database: 'demo' } };
const target = { database: 'demo', table: 'orders' };
const signal = new AbortController().signal;
const count = [{ op: 'count', as: 'total' }];
const next = (page: TableResult) => ({ cursor: page.page!.nextCursor!, version: page.version! });

test('Work only advertises declared metadata and structured SQL reads, with the same columns as Explorer', async () => {
    expect(manifest.minHostVersion).toBe('0.45.0');
    expect(manifest.driver.reads.map((read) => read.method)).toEqual(['describeMetadata', 'sqlRead_analyze', 'sqlRead_rows']);
    const connection = await open(config, signal, fixture);
    const invoke = (method: string, args: Record<string, unknown>) => connection.invoke!({ method, args }, signal);
    try {
        const columns = await connection.describeTable!(target, signal);
        expect(await invoke('describeMetadata', target)).toEqual({ version: 1, columns, coverage: 'complete', origin: 'declared' });
        expect(await invoke('sqlRead_analyze', { table: 'orders', measures: count })).toEqual({
            kind: 'dory.table.v1',
            columns: [{ name: 'total', type: 'UInt64' }],
            rows: [{ total: '73' }],
            replayable: true,
            scope: 'complete',
        });
    } finally {
        await connection.close();
    }
});

test('a continuation survives reopening and detects snapshot changes', async () => {
    let snapshot = 'a'.repeat(32);
    const network: DriverNetwork = {
        async fetch(url, init) {
            if (String(init?.body).includes('SELECT snapshot_id FROM FUSE_SNAPSHOT')) {
                return Response.json({
                    id: 'current',
                    state: 'Succeeded',
                    schema: [{ name: 'snapshot_id', type: 'String' }],
                    data: [[snapshot]],
                });
            }
            return fixture.fetch(url, init);
        },
    };
    async function request(args: Record<string, unknown>) {
        const connection = await open(config, signal, network);
        try {
            return (await connection.invoke!({ method: 'sqlRead_rows', args }, signal)) as TableResult;
        } finally {
            await connection.close();
        }
    }
    const first = await request(target);
    expect(first).toMatchObject({
        scope: 'partial',
        replayable: true,
        page: { offset: 0, total: 73, rowKey: '_rowNumber', nextCursor: '50' },
    });
    expect(first.rows).toHaveLength(50);
    const doryPage = next(first);
    const second = await request({ ...target, doryPage });
    expect(second.page).toEqual({ offset: 50, total: 73, rowKey: '_rowNumber' });
    expect(second.rows[0]).toEqual({ id: '51', label: 'orders 51', _rowNumber: 51 });
    expect(second.version).toEqual(first.version);
    await expect(request({ ...target, doryPage: { ...doryPage, cursor: '-1' } })).rejects.toThrow('SNAPSHOT_CHANGED');
    snapshot = 'b'.repeat(32);
    await expect(request({ ...target, doryPage })).rejects.toThrow('SNAPSHOT_CHANGED');
    expect((await request(target)).version).not.toEqual(first.version);
});

function wire(options: { length?: number; engine?: string; invalidId?: boolean; truncatedSchema?: boolean } = {}) {
    const requests: string[] = [];
    const network: DriverNetwork = {
        async fetch(url, init) {
            const { sql, session } = JSON.parse(String(init?.body));
            if (session.database !== 'demo') throw Error('WRONG_DATABASE');
            requests.push(sql);
            const response = (schema: [string, string][], data: (string | null)[][]) =>
                Response.json({
                    id: 'test',
                    state: 'Succeeded',
                    schema: schema.map(([name, type]) => ({ name, type })),
                    data,
                });
            if (sql.startsWith('SELECT engine ')) return response([['engine', 'String']], [[options.engine ?? 'VIEW']]);
            if (sql.startsWith('SELECT snapshot_id '))
                return response([['snapshot_id', 'String']], [[options.invalidId ? "1' OR '1" : 'a'.repeat(32)]]);
            if (sql.startsWith('DESCRIBE ') && options.truncatedSchema)
                return response(
                    [
                        ['name', 'String'],
                        ['type', 'String'],
                        ['nullable', 'String'],
                    ],
                    Array.from({ length: 10001 }, (_, i) => ['n' + i, 'INT', 'NO']),
                );
            if (sql.startsWith('SELECT "label", SUM("id")'))
                return response(
                    [
                        ['label', 'Nullable(String)'],
                        ['total', 'Nullable(UInt64)'],
                        ['items', 'UInt64'],
                    ],
                    [[null, '18446744073709551614', '2']],
                );
            if (sql.startsWith('SELECT "id"'))
                return response(
                    [
                        ['id', 'UInt64'],
                        ['label', 'Nullable(String)'],
                    ],
                    Array.from({ length: options.length ?? 100 }, (_, i) => [String(i), null]),
                );
            return fixture.fetch(url, init);
        },
    };
    const studio = workbench(config, network);
    return {
        requests,
        run: async (method: string, args: Record<string, unknown>) => (await studio.invoke({ method, args }, signal)) as TableResult,
        close: studio.close,
    };
}

test('grouping and filters execute on the pinned server snapshot before the output limit', async () => {
    const { run, requests, close } = wire({ engine: 'FUSE' });
    try {
        const result = await run('sqlRead_analyze', {
            ...target,
            groupBy: ['label'],
            filter: { label: null },
            measures: [
                { op: 'sum', column: 'id', as: 'total' },
                { op: 'count', as: 'items' },
            ],
        });
        expect(requests.at(-1)).toBe(
            'SELECT "label", SUM("id") AS "total", COUNT(*) AS "items" FROM "demo"."orders" AT (SNAPSHOT => ' +
                "'" +
                'a'.repeat(32) +
                "') " +
                'WHERE "label" IS NULL GROUP BY 1 ORDER BY 1 LIMIT 5001',
        );
        expect(result).toMatchObject({
            scope: 'complete',
            replayable: true,
            rows: [{ label: null, total: '18446744073709551614', items: '2' }],
        });
        expect(result.columns.map((c) => c.name)).toEqual(['label', 'total', 'items']);
    } finally {
        close();
    }
});

test('a view uses content-bound continuation, stable ordering and literal-only filters', async () => {
    const options = { length: 61 };
    const { run, requests, close } = wire(options);
    try {
        const text = "'; DROP TABLE orders; --";
        const filter = { label: text, id: '9007199254740993' };
        const first = await run('sqlRead_rows', { ...target, filter });
        expect(requests.at(-1)).toContain('FROM "demo"."orders" WHERE "id" = to_string(from_hex(');
        expect(requests.at(-1)).toContain(Buffer.from(text).toString('hex'));
        expect(requests.at(-1)).not.toContain('DROP TABLE');
        expect(requests.at(-1)).toContain('ORDER BY 1, 2 LIMIT 5001');
        const doryPage = next(first);
        expect((await run('sqlRead_rows', { ...target, filter: { id: filter.id, label: text }, doryPage })).rows).toHaveLength(11);
        await expect(run('sqlRead_rows', { ...target, filter: { label: null }, doryPage })).rejects.toThrow('SNAPSHOT_CHANGED');
        expect(requests.at(-1)).toContain('"label" IS NULL');
        options.length++;
        await expect(run('sqlRead_rows', { ...target, filter, doryPage })).rejects.toThrow('SNAPSHOT_CHANGED');
    } finally {
        close();
    }
});

test('truncated output is never replayable and a truncated schema is never marked complete', async () => {
    const large = wire({ length: 5001 });
    const wide = wire({ truncatedSchema: true });
    try {
        const result = await large.run('sqlRead_rows', target);
        expect(result.scope).toBe('partial');
        expect(result.replayable).toBe(false);
        expect(result.page).toBeUndefined();
        await expect(wide.run('describeMetadata', target)).rejects.toThrow('RESULT_SCHEMA_TOO_LARGE');
    } finally {
        large.close();
        wide.close();
    }
});

test('rejects SQL fragments, unverified columns, forged snapshots and invalid filters', async () => {
    const { run, requests, close } = wire({ engine: 'FUSE', invalidId: true });
    try {
        for (const method of ['describeMetadata', 'sqlRead_rows', 'sqlRead_analyze']) {
            await expect(run(method, { ...target, sql: 'SELECT 1' })).rejects.toThrow('INVALID_REQUEST');
            await expect(run(method, { ...target, readOnly: false })).rejects.toThrow('INVALID_REQUEST');
        }
        for (const filter of [{ id: NaN }, { id: 9007199254740992 }, { id: [] }, { constructor: 1 }, JSON.parse('{"__proto__":1}')]) {
            await expect(run('sqlRead_rows', { ...target, filter })).rejects.toThrow('INVALID_REQUEST');
        }
        for (const measures of [[{ op: 'sum', as: 'v' }], [{ op: 'drop', column: 'id', as: 'v' }], [{ op: 'count', as: '__proto__' }]]) {
            await expect(run('sqlRead_analyze', { ...target, measures })).rejects.toThrow('INVALID_REQUEST');
        }
        expect(requests).toEqual([]);
        await expect(run('sqlRead_rows', { ...target, columns: ['unseen'] })).rejects.toThrow('INVALID_REQUEST');
        await expect(run('sqlRead_rows', { ...target, columns: ['id', 'id'] })).rejects.toThrow('INVALID_REQUEST');
        await expect(run('sqlRead_analyze', { ...target, groupBy: ['id'], measures: [{ op: 'count', as: 'id' }] })).rejects.toThrow(
            'INVALID_REQUEST',
        );
        await expect(run('sqlRead_rows', target)).rejects.toThrow('INVALID_RESPONSE');
        expect(requests.some((sql) => sql.includes(' AT (SNAPSHOT'))).toBe(false);
    } finally {
        close();
    }
});

test.skipIf(!process.env.STUDIO_TEST_ENDPOINT)(
    'Databend computes whole-table aggregates, preserves types and invalidates old pages',
    async () => {
        const endpoint = process.env.STUDIO_TEST_ENDPOINT!;
        const signal = AbortSignal.timeout(90000);
        const connection = await open(
            { remote: { endpoint, username: process.env.STUDIO_TEST_USER!, password: process.env.STUDIO_TEST_PASSWORD ?? '' } },
            signal,
            { fetch },
        );
        const database = 'analysis_' + randomUUID().replaceAll('-', '');
        const table = 'orders';
        const sql = (sql: string) => connection.executeSql!({ sql, limit: 20, readOnly: false }, signal);
        const invoke = async (method: string, args: Record<string, unknown>) =>
            (await connection.invoke!({ method, args: { database, table, ...args } }, signal)) as TableResult;
        let created = false;
        try {
            await sql('CREATE DATABASE ' + database);
            created = true;
            await sql(
                'CREATE TABLE ' +
                    database +
                    '.orders (id BIGINT UNSIGNED NOT NULL, shop INT NOT NULL, amount INT NOT NULL, price DECIMAL(35,5), note VARCHAR NULL, paid BOOLEAN, status VARCHAR NOT NULL)',
            );
            await sql(
                'INSERT INTO ' +
                    database +
                    ".orders SELECT number + 9007199254740993, number % 120, 100, 12345678901234567890.12345, NULL, TRUE, IF(number < 6000,'valid','cancelled') FROM numbers(6120)",
            );
            expect(await invoke('describeMetadata', {})).toMatchObject({
                coverage: 'complete',
                origin: 'declared',
                columns: await connection.describeTable!({ database, table }, signal),
            });
            const totals = { filter: { status: 'valid' }, measures: [{ op: 'sum', column: 'amount', as: 'revenue' }, ...count] };
            expect(await invoke('sqlRead_analyze', totals)).toMatchObject({
                scope: 'complete',
                replayable: true,
                rows: [{ revenue: '600000', total: '6000' }],
            });
            const byShop = { ...totals, groupBy: ['shop'] };
            const first = await invoke('sqlRead_analyze', byShop);
            expect(first.page).toMatchObject({ total: 120, nextCursor: '50' });
            const second = await invoke('sqlRead_analyze', { ...byShop, doryPage: next(first) });
            const last = await invoke('sqlRead_analyze', { ...byShop, doryPage: next(second) });
            expect([...first.rows, ...second.rows, ...last.rows].map(({ shop, revenue }) => [shop, revenue])).toEqual(
                Array.from({ length: 120 }, (_, i) => [i, '5000']),
            );
            const filtered = await invoke('sqlRead_rows', { filter: { id: '9007199254740993', note: null, paid: true } });
            expect(filtered).toMatchObject({
                scope: 'complete',
                rows: [{ id: '9007199254740993', price: '12345678901234567890.12345', note: null, paid: true, status: 'valid' }],
            });
            expect(await invoke('sqlRead_rows', { columns: ['id'] })).toMatchObject({ scope: 'partial', replayable: false });
            await sql('INSERT INTO ' + database + ".orders VALUES (71,0,5,NULL,'NULL',FALSE,'valid')");
            await expect(invoke('sqlRead_analyze', { ...byShop, doryPage: next(first) })).rejects.toThrow('SNAPSHOT_CHANGED');
            expect((await invoke('sqlRead_analyze', totals)).rows).toEqual([{ revenue: '600005', total: '6001' }]);
            await sql('CREATE VIEW ' + database + '.paid AS SELECT id, note FROM ' + database + '.orders WHERE NOT paid');
            expect((await invoke('sqlRead_rows', { table: 'paid' })).rows).toEqual([{ id: '71', note: 'NULL' }]);
        } finally {
            try {
                if (created) await sql('DROP DATABASE ' + database);
            } finally {
                await connection.close();
            }
        }
    },
    120000,
);
