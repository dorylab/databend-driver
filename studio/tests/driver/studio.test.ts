import { randomUUID } from 'node:crypto';
import { test, expect } from 'vitest';
import { open } from '../../driver/src/index';
import { workbench } from '../../driver/src/studio';
import type { Inspection, Receipt, Snapshot, SourceFile } from '../../shared/studio';

const signal = AbortSignal.timeout(90000);
const config = { remote: { endpoint: 'https://preview.invalid', username: 'sample' } };
const target = { database: 'demo', table: 'orders' };
const snapshot = 'a'.repeat(32);
const csv = { stage: '~', path: 'orders.csv', size: '49', modified: '2026-03-12 10:04:00', checksum: '', format: 'CSV', header: true };
test('preview uses selected file and exact snapshot', async () => {
    const driver = await open({ ...config, preview: true }, signal);
    try {
        const invoke = (method: string, args: Record<string, unknown>) => driver.invoke!({ method, args }, signal);
        const inspected = (await invoke('sqlRead_inspect', csv)) as Inspection;
        expect(inspected.fields.map((f) => f.name)).toEqual(['id', 'label']);
        expect(inspected.sample.columns.map((c) => c.name)).toEqual(['id', 'label']);
        expect(inspected.sample.rows[0]).toEqual(['101', 'Boston']);
        expect(await invoke('sqlRead_snapshots', { ...target, offset: 0 })).toHaveLength(2);
        expect(await invoke('sqlRead_snapshot', { ...target, snapshot })).toMatchObject({
            rows: [
                ['101', 'Boston'],
                ['102', 'Tokyo'],
                ['103', 'Berlin'],
            ],
        });
        await expect(invoke('sqlRead_inspect', { ...csv, size: '51' })).rejects.toThrow('CURSOR_EXPIRED');
    } finally {
        await driver.close();
    }
});
test('rejects unexpected SQL, file traversal, invalid types and malformed snapshot IDs before HTTP', async () => {
    let requests = 0;
    const studio = workbench(config, {
        fetch: async () => {
            requests++;
            throw Error('unexpected');
        },
    });
    for (const [method, args] of [
        ['sqlRead_snapshot', { ...target, snapshot: "' OR 1=1" }],
        ['sqlRead_snapshot', { ...target, snapshot, sql: 'SELECT 1' }],
        ['sqlRead_diff', { ...target, snapshot, baseline: "' OR 1=1", keys: ['id'], offset: 0 }],
        ['sqlRead_diff', { ...target, snapshot, baseline: snapshot, keys: [], offset: 0 }],
        ['sqlRead_inspect', { ...csv, path: '../a.csv' }],
        ['sqlWrite_beginUpload', { stage: '~', name: '../x.csv', size: 2 }],
        ['sqlWrite_create', { ...target, input: csv, fields: [{ name: 'id', type: 'INT); DROP TABLE demo', nullable: false }] }],
        ['sqlWrite_chunk', { id: randomUUID(), offset: 0, data: 'AAAA' }],
    ] as const)
        await expect(studio.invoke({ method, args }, signal)).rejects.toThrow('INVALID_REQUEST');
    expect(requests).toBe(0);
    studio.close();
});
test('lost response after a submitted restore never retries or overwrites the source', async () => {
    const statements: string[] = [];
    const studio = workbench(config, {
        fetch: async (_url, init) => {
            if (init?.body) statements.push(JSON.parse(String(init.body)).sql);
            throw Error('offline');
        },
    });
    const result = await studio.invoke({ method: 'sqlWrite_restore', args: { ...target, snapshot, name: 'recovered' } }, signal);
    expect(result).toMatchObject({ status: 'unknown', queryId: expect.any(String) });
    expect(statements).toEqual(['CREATE TABLE "recovered" AS SELECT * FROM "demo"."orders" AT (SNAPSHOT => ' + "'" + snapshot + "')"]);
    studio.close();
});

// Only run with a designated disposable account. Cleanup is scoped to newly created names.
test.skipIf(!process.env.STUDIO_TEST_ENDPOINT)(
    'real Stage upload, create, append, comparison and non-destructive restore',
    async () => {
        const endpoint = process.env.STUDIO_TEST_ENDPOINT!;
        const connection = await open(
            { remote: { endpoint, username: process.env.STUDIO_TEST_USER!, password: process.env.STUDIO_TEST_PASSWORD ?? '' } },
            signal,
            { fetch },
        );
        const invoke = async <T>(method: string, args: Record<string, unknown>) =>
            (await connection.invoke!({ method, args }, signal)) as T;
        const sql = (sql: string) => connection.executeSql!({ sql, readOnly: false, limit: 50 }, signal);
        const db = 'verify_' + randomUUID().replaceAll('-', '');
        const dest = { database: db, table: 'orders' };
        let dbCreated = false,
            stageCreated = false;
        try {
            await sql('CREATE DATABASE ' + db);
            dbCreated = true;
            await sql('CREATE STAGE ' + db);
            stageCreated = true;
            const content = Buffer.from('id,label\n1,Tokyo\n2,London\n');
            const { id } = await invoke<{ id: string }>('sqlWrite_beginUpload', { stage: db, name: 'orders.csv', size: content.length });
            for (let offset = 0; offset < content.length; offset += 10)
                await invoke('sqlWrite_chunk', { id, offset, data: content.subarray(offset, offset + 10).toString('base64') });
            const { path } = await invoke<{ path: string }>('sqlWrite_finishUpload', { id });
            const [file] = await invoke<SourceFile[]>('sqlRead_files', { stage: db, offset: 0, path });
            const input = { ...file, format: 'CSV', header: true };
            const { fields } = await invoke<Inspection>('sqlRead_inspect', input);
            expect(fields.map((f) => f.name)).toEqual(['id', 'label']);
            expect(await invoke('sqlWrite_create', { ...dest, input, fields })).toMatchObject({ status: 'done' });
            const mapping = fields.map((f, i) => ({ ...f, source: String(i + 1) }));
            const copy = () => invoke<Receipt>('sqlWrite_copy', { ...dest, input, fields: mapping });
            expect((await copy()).result?.rows[0][1]).toBe(2);
            expect((await copy()).result?.rows).toHaveLength(0);
            for (const format of ['NDJSON', 'PARQUET']) {
                await sql(
                    'COPY INTO @' + db + '/' + format + "/ FROM (SELECT '3' AS id, 'Rome' AS label) FILE_FORMAT=(TYPE=" + format + ')',
                );
                const files = await invoke<SourceFile[]>('sqlRead_files', { stage: db, offset: 0, folder: format });
                const staged = { ...files.find((f) => f.path.startsWith(format + '/')), format, header: false };
                const inspected = await invoke<Inspection>('sqlRead_inspect', staged);
                expect(inspected.sample.rows).toHaveLength(1);
                expect(inspected.sample.columns.map((c) => c.name).sort()).toEqual(['id', 'label']);
                const fresh = { database: db, table: 'new_' + format.toLowerCase() };
                expect(await invoke('sqlWrite_create', { ...fresh, input: staged, fields: inspected.fields })).toMatchObject({
                    status: 'done',
                });
                const actual = await connection.describeTable!(fresh, signal);
                const copied = await invoke<Receipt>('sqlWrite_copy', {
                    ...fresh,
                    input: staged,
                    fields: actual.map((c) => ({ name: c.name, source: c.name, type: c.type, nullable: !!c.nullable })),
                });
                expect(copied.result?.rows[0][1]).toBe(1);
                expect((await sql('SELECT id,label FROM ' + db + '.' + fresh.table)).rows).toEqual([['3', 'Rome']]);
                const result = await invoke<Receipt>('sqlWrite_copy', {
                    ...dest,
                    input: staged,
                    fields: fields.map((f) => ({ ...f, source: f.name })),
                });
                expect(result.result?.rows[0][1]).toBe(1);
            }
            const history = await invoke<Snapshot[]>('sqlRead_snapshots', { ...dest, offset: 0 });
            expect(history[0].rows).toBe('4');
            const delta = { database: db, table: 'changes' };
            await sql('CREATE TABLE ' + db + '.changes (id INT, label VARCHAR NULL, amount DECIMAL(24,2))');
            await sql('INSERT INTO ' + db + ".changes VALUES (1,'old',9007199254740993.01),(2,'gone',2),(3,NULL,3)");
            await sql('INSERT OVERWRITE ' + db + ".changes VALUES (3,NULL,3),(1,NULL,9007199254740993.02),(4,'new',4)");
            const [after, before] = await invoke<Snapshot[]>('sqlRead_snapshots', { ...delta, offset: 0 });
            const params = { ...delta, snapshot: after.id, baseline: before.id, keys: ['id'], offset: 0 };
            expect(await invoke('sqlRead_diff', params)).toMatchObject({
                totals: { added: '1', removed: '1', modified: '1' },
                more: false,
                changes: [
                    { kind: 'modified', before: [1, 'old', '9007199254740993.01'], after: [1, null, '9007199254740993.02'] },
                    { kind: 'removed', after: null },
                    { kind: 'added', before: null },
                ],
            });
            expect(await invoke('sqlRead_diff', { ...params, keys: ['label'] })).toEqual({ issue: 'invalidKey' });
            expect(await invoke('sqlRead_diff', { ...params, keys: ['id" OR TRUE --'] })).toEqual({ issue: 'invalidKey' });
            expect(await invoke('sqlRead_diff', { ...params, snapshot: before.id })).toMatchObject({ changes: [], more: false });
            expect(
                await invoke('sqlRead_diff', { ...dest, baseline: history.at(-1)!.id, snapshot: history[0].id, keys: ['id'], offset: 0 }),
            ).toEqual({ issue: 'invalidKey' });
            await sql('INSERT INTO ' + db + '.changes SELECT number + 100, NULL, 5 FROM numbers(110)');
            const [latest] = await invoke<Snapshot[]>('sqlRead_snapshots', { ...delta, offset: 0 });
            const paged = { ...params, baseline: after.id, snapshot: latest.id, keys: ['id', 'amount'] };
            expect(await invoke('sqlRead_diff', paged)).toMatchObject({ more: true, totals: { added: '110' } });
            expect(await invoke('sqlRead_diff', { ...paged, offset: 100 })).toMatchObject({
                more: false,
                changes: expect.arrayContaining([{ kind: 'added', before: null, after: [209, null, '5.00'] }]),
            });
            const restore = { ...dest, snapshot: history[history.length - 1].id, name: 'recovered' };
            expect(await invoke('sqlWrite_restore', restore)).toMatchObject({ status: 'done' });
            expect(await invoke('sqlWrite_restore', restore)).toMatchObject({ status: 'failed', errorCode: expect.any(Number) });
            expect(await invoke('sqlWrite_restore', { ...restore, targetDatabase: db, name: 'another_copy' })).toMatchObject({
                status: 'done',
            });
            expect((await invoke<{ rows: unknown[] }>('sqlRead_history', { ...dest, path })).rows).toHaveLength(1);
            await sql('CREATE FILE FORMAT ' + db + " TYPE=CSV FIELD_DELIMITER=';'");
            try {
                const formats = await invoke<{ name: string; options: string }[]>('sqlRead_csvFormats', {});
                const csvFormat = formats.find((item) => item.name === db);
                expect(csvFormat).toBeDefined();
                const preset = { ...input, csvFormat, header: false };
                const inspected = await invoke<Inspection>('sqlRead_inspect', preset);
                expect(inspected.sample.columns.map((c) => c.name)).toEqual(['$1']);
                expect(inspected.sample.rows[0]).toEqual(['id,label']);
                const named = { database: db, table: 'custom_csv' };
                await sql('CREATE TABLE ' + db + '.custom_csv (line STRING NULL)');
                const receipt = await invoke<Receipt>('sqlWrite_copy', {
                    ...named,
                    input: preset,
                    fields: (await connection.describeTable!(named, signal)).map((c) => ({ ...c, source: '1', nullable: !!c.nullable })),
                });
                expect(receipt.result?.rows[0][1]).toBe(3);
            } finally {
                await sql('DROP FILE FORMAT ' + db);
            }
            expect((await sql('SELECT * FROM ' + db + '.recovered ORDER BY id')).rows).toEqual([
                ['1', 'Tokyo'],
                ['2', 'London'],
            ]);
            expect((await sql('SELECT * FROM ' + db + '.orders')).rows).toHaveLength(4);
        } finally {
            try {
                if (stageCreated) await sql('DROP STAGE ' + db);
            } finally {
                try {
                    if (dbCreated) await sql('DROP DATABASE ' + db);
                } finally {
                    await connection.close();
                }
            }
        }
    },
    60000,
);

test('a cancelled upload releases the stream and invalidates its token', async () => {
    const requests: AbortSignal[] = [];
    const studio = workbench(config, {
        fetch: async (_url, init) => {
            requests.push(init!.signal!);
            const reader = (init!.body as ReadableStream).getReader();
            while (!(await reader.read()).done) {
                /* consume multipart body */
            }
            return Response.json({ state: 'SUCCESS', files: ['test.csv'] });
        },
    });
    const invoke = async (method: string, args: Record<string, unknown>) => studio.invoke({ method, args }, signal);
    const begin = () => invoke('sqlWrite_beginUpload', { stage: '~', name: 'test.csv', size: 4 }) as Promise<{ id: string }>;
    try {
        const first = await begin();
        await invoke('sqlWrite_cancelUpload', first);
        expect(requests[0].aborted).toBe(true);
        const second = await begin();
        await expect(invoke('sqlWrite_finishUpload', first)).rejects.toThrow('INVALID_REQUEST');
        await expect(invoke('sqlWrite_chunk', { ...second, offset: 1, data: 'YWJj' })).rejects.toThrow('INVALID_REQUEST');
        expect(requests[1].aborted).toBe(true);
        await begin();
    } finally {
        studio.close();
    }
    expect(requests[2].aborted).toBe(true);
});
