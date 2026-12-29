import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { hello, open, test as probe } from '../../driver/src/index';
import { query } from '../../driver/src/http';

const remote = {
    endpoint: 'https://warehouse.example',
    username: 'reader',
    password: '',
    database: 'analytics',
    role: 'analyst',
    warehouse: 'compute',
};
const config = { remote };
const signal = new AbortController().signal;
const base = '/v1/query/q1/';
const schema = [
    { name: 'i', type: 'UInt64' },
    { name: 'i', type: 'Decimal(38, 2)' },
    { name: 'n', type: 'Nullable(String)' },
    { name: 'text', type: 'String' },
];
const data = [['18446744073709551615', '123456789012345678.90', null, 'NULL']];
function page(extra: Record<string, unknown> = {}, headers?: Record<string, string>) {
    return Response.json({ id: 'q1', state: 'Succeeded', data: [], schema: [], ...extra }, { headers });
}
const probeSql = "SELECT 1, CAST(NULL AS Nullable(String)), 'NULL'";
function probePage(nullCell: string | null = null) {
    return page({
        schema: [
            { name: '1', type: 'UInt8' },
            { name: 'nullable', type: 'Nullable(String)' },
            { name: 'text', type: 'String' },
        ],
        data: [['1', nullCell, 'NULL']],
    });
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(probePage())));
afterEach(() => vi.unstubAllGlobals());

test('an empty running page can precede data; metadata, precision, NULLs and node routing survive pagination', async () => {
    const connection = await open(config, signal);
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
            page(
                { state: 'Starting', node_id: 'query-a', next_uri: base + 'page/0' },
                { 'X-DATABEND-ROUTE-HINT': 'route1', 'Set-Cookie': 'session=a; HttpOnly' },
            ),
        )
        .mockResolvedValueOnce(page({ schema, data, next_uri: base + 'final' }))
        .mockResolvedValueOnce(page());
    vi.stubGlobal('fetch', fetcher);
    const result = await connection.executeSql!({ sql: 'SELECT * FROM t', database: 'sales', limit: 5, readOnly: true }, signal);
    expect(result).toMatchObject({ columns: schema, rows: data, truncated: false });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        remote.endpoint + '/v1/query',
        remote.endpoint + base + 'page/0',
        remote.endpoint + base + 'final',
    ]);
    const init = fetcher.mock.calls[0][1]!;
    expect(JSON.parse(String(init.body))).toMatchObject({ sql: 'SELECT * FROM t', session: { database: 'sales', role: 'analyst' } });
    const headers = new Headers(fetcher.mock.calls[1][1]!.headers);
    expect(headers.get('x-databend-sticky-node')).toBe('query-a');
    expect(headers.get('x-databend-route-hint')).toBe('route1');
    expect(headers.get('x-databend-warehouse')).toBe('compute');
    expect(headers.get('cookie')).toBe('session=a');
});

test('a late SQL error is surfaced even after a page of data', async () => {
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page({ schema, data, next_uri: base + 'page/1' }))
        .mockResolvedValueOnce(page({ state: 'Failed', error: { code: 400, message: 'private input' } }))
        .mockResolvedValue(page());
    vi.stubGlobal('fetch', fetcher);
    await expect(query(remote, 'SELECT * FROM t', undefined, 10, signal)).rejects.toThrow('SQL_ERROR');
});

test('a submitted write is sent once when its response is lost', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValueOnce(Error('lost socket')).mockResolvedValue(page());
    vi.stubGlobal('fetch', fetcher);
    await expect(query(remote, 'INSERT INTO t VALUES (1)', undefined, 1, signal, true)).rejects.toThrow('SQL_OUTCOME_UNKNOWN');
    expect(fetcher.mock.calls.filter(([url]) => url === remote.endpoint + '/v1/query')).toHaveLength(1);
});

test('unsafe page URLs are refused and unfinished queries are cancelled and released', async () => {
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page({ state: 'Running', next_uri: 'https://elsewhere.example/next' }))
        .mockResolvedValue(page());
    vi.stubGlobal('fetch', fetcher);
    await expect(query(remote, 'SELECT 1', undefined, 1, signal)).rejects.toThrow('INVALID_RESPONSE');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
        remote.endpoint + '/v1/query',
        remote.endpoint + base + 'kill',
        remote.endpoint + base + 'final',
    ]);
});

test('scan quotes individual names, respects projection, detects more rows and uses request database', async () => {
    const connection = await open(config, signal);
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page({ schema: [{ name: 'A"b', type: 'Int32' }], data: [['42'], ['43']] }))
        .mockResolvedValue(page());
    vi.stubGlobal('fetch', fetcher);
    expect(await connection.scan!({ database: 'sales', table: 'orders.2025', columns: ['A"b'], limit: 1, offset: 10 }, signal)).toEqual({
        rows: [{ 'A"b': 42 }],
        nextOffset: 11,
        hasMore: true,
    });
    expect(JSON.parse(String(fetcher.mock.calls[0][1]!.body))).toMatchObject({
        sql: 'SELECT "A""b" FROM "orders.2025" LIMIT 2 OFFSET 10',
        session: { database: 'sales' },
    });
});

test('cancel releases the query with a fresh signal; close stops subsequent queries', async () => {
    const connection = await open(config, signal);
    const controller = new AbortController();
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page({ state: 'Running', next_uri: base + 'page/0' }))
        .mockImplementationOnce(async () => {
            controller.abort();
            throw controller.signal.reason;
        })
        .mockResolvedValue(page());
    vi.stubGlobal('fetch', fetcher);
    await expect(connection.listTables!({}, controller.signal)).rejects.toThrow();
    expect(fetcher.mock.calls.slice(2).map(([url]) => url)).toEqual([remote.endpoint + base + 'kill', remote.endpoint + base + 'final']);
    expect(fetcher.mock.calls[2][1]!.signal?.aborted).toBe(false);
    await connection.close();
    await expect(connection.listTables!({}, signal)).rejects.toThrow();
});

test('auth failures are definite and credentials never appear in the message', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('private detail', { status: 401 }));
    vi.stubGlobal('fetch', fetcher);
    await expect(probe(config, signal)).rejects.toThrow('ACCESS_DENIED');
    expect(await hello()).toMatchObject({ protocolVersion: 1, methods: [] });
});

test('an invalid role may return a 200 SQL error before Databend assigns a query ID', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(page({ id: '', state: 'Failed', error: { code: 2206 } }));
    vi.stubGlobal('fetch', fetcher);
    await expect(query(remote, 'SELECT 1', undefined, 1, signal)).rejects.toThrow('SQL_ERROR');
    expect(fetcher).toHaveBeenCalledTimes(1);
});
test('the driver places the configured visible database first', async () => {
    const connection = await open(config, signal);
    vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>().mockResolvedValue(page({ schema: [{ name: 'name', type: 'String' }], data: [['default'], ['analytics']] })),
    );
    expect(await connection.listDatabases!({}, signal)).toEqual([{ database: 'analytics' }, { database: 'default' }]);
});

test('loss of the final cleanup response preserves a confirmed write acknowledgement', async () => {
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page({ next_uri: base + 'final', stats: { write_progress: { rows: 8 } } }))
        .mockRejectedValueOnce(Error('cleanup connection lost'))
        .mockResolvedValue(page());
    vi.stubGlobal('fetch', fetcher);
    const got = await query(remote, 'INSERT INTO t SELECT * FROM source', undefined, 5, signal, true);
    expect(got).toEqual({ columns: [], rows: [], truncated: false, affectedRows: 8 });
    expect(fetcher.mock.calls.filter(([url]) => url === remote.endpoint + '/v1/query')).toHaveLength(1);
    expect(fetcher.mock.calls[1][1]?.method).toEqual('GET');
});

test.each([
    ['connect', probe],
    ['open a saved connection', open],
] as const)('%s checks unambiguous SQL NULL encoding before user queries', async (_, entry) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(probePage('NULL'));
    vi.stubGlobal('fetch', fetcher);
    await expect(entry(config, signal)).rejects.toThrow('REMOTE_SERVER_INCOMPATIBLE');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({
        sql: probeSql,
        session: { database: 'analytics', role: 'analyst', settings: { format_null_as_str: '0' } },
    });
});

test('the stream pulls each server page once and stops at the requested limit', async () => {
    const connection = await open(config, signal);
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page({ schema, data, next_uri: base + 'page/1' }))
        .mockResolvedValueOnce(page({ schema, data: [...data, ...data] }));
    vi.stubGlobal('fetch', fetcher);
    const first = await connection.openSqlStream!({ sql: 'SELECT * FROM orders', readOnly: true, limit: 2 }, signal);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(first.rows).toEqual(data);
    const last = await connection.readSqlStream!({ cursor: first.cursor! }, signal);
    expect(last.rows).toEqual(data);
    expect(last.cursor).toBeUndefined();
    expect(last.truncated).toBe(true);
    await expect(connection.readSqlStream!({ cursor: first.cursor! }, signal)).rejects.toThrow('CURSOR_EXPIRED');
    expect(fetcher.mock.calls.filter(([url]) => url === remote.endpoint + '/v1/query')).toHaveLength(1);
    await connection.close();
});

test('import previews are inert and row values are encoded separately from identifiers', async () => {
    const connection = await open(config, signal);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page({ stats: { write_progress: { rows: 1 } } }));
    vi.stubGlobal('fetch', fetcher);
    const target = { table: 'a"b', database: 'sales', columns: [{ name: 'v', type: 'string', nullable: true }] };
    expect(await connection.createTable!({ ...target, preview: true }, signal)).toBe('CREATE TABLE "a""b" ("v" STRING NULL)');
    expect(fetcher).not.toHaveBeenCalled();
    const value = "中文 ' \\ --";
    expect(await connection.appendRows!({ ...target, rows: [[value]] }, signal)).toBe(1);
    const body = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(body.sql).toContain(Buffer.from(value).toString('hex'));
    expect(body.sql).not.toContain(value);
    expect(body.session.database).toBe('sales');
    await connection.close();
});

test('read-only SQL and read-only streams reject writes before touching the network', async () => {
    const connection = await open(config, signal);
    try {
        for (const sql of [
            'DELETE FROM orders',
            'SELECT 1; DELETE FROM orders',
            'SELECT * INTO target FROM orders',
            'SELECT NEXT VALUE FOR order_sequence',
            'SELECT side_effect(id) FROM orders',
            'SELECT 1 /* comment */; INSERT INTO orders VALUES (1)',
        ]) {
            const params = { sql, readOnly: true, limit: 10 };
            expect(() => connection.executeSql!(params, signal)).toThrow('SQL_READ_ONLY');
            expect(() => connection.openSqlStream!(params, signal)).toThrow('SQL_READ_ONLY');
        }
        expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
        await connection.close();
    }
});

test('page schema drift or an unknown Boolean cannot change values silently', async () => {
    const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(page({ schema, data, next_uri: base + 'page/1' }))
        .mockResolvedValueOnce(page({ schema: [...schema].reverse(), data }))
        .mockResolvedValueOnce(page())
        .mockResolvedValueOnce(page({ schema: [{ name: 'available', type: 'Nullable(Boolean)' }], data: [['maybe']] }))
        .mockResolvedValue(page());
    vi.stubGlobal('fetch', fetcher);
    await expect(query(remote, 'SELECT * FROM t', undefined, 10, signal)).rejects.toThrow('INVALID_RESPONSE');
    await expect(query(remote, 'SELECT available FROM t', undefined, 10, signal)).rejects.toThrow('INVALID_RESPONSE');
});
