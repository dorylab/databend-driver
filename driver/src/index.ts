import type { AppDriver, DriverConnection, DriverNetwork, Features, RemoteConfig } from '@getdory/app-protocol';
import { randomUUID } from 'node:crypto';
import { originFor, pages, query, type Remote } from './http';

const features: Features = {
    capabilities: [
        'catalog.databases',
        'catalog.list',
        'schema.read',
        'data.scan',
        'sql.execute',
        'sql.write',
        'sql.stream',
        'data.import',
        'table.rename',
    ],
    methods: [],
};
export const hello: AppDriver['hello'] = () => ({ protocolVersion: 1, ...features });

type Driver = AppDriver<RemoteConfig>;

export function configuration({ remote }: RemoteConfig): Remote {
    const { endpoint, username, password = '', database, warehouse, role } = remote;
    if (!endpoint || !username || !/^[^:\p{Cc}]+$/u.test(username)) throw Error('INVALID_REQUEST');
    const config = { endpoint, username, password, database, warehouse, role };
    try {
        originFor(config);
    } catch {
        throw Error('INVALID_REQUEST');
    }
    if (warehouse && /[^\x20-\x7e]/.test(warehouse)) throw Error('INVALID_REQUEST');
    return config;
}

// Databend preserves backslashes in identifiers. Backticks allow them
// unambiguously even at the end of a name; double quotes escape by doubling.
export function identifier(value: string) {
    if (!value || value.includes('\0')) throw Error('INVALID_IDENTIFIER');
    if (value.includes('\\')) {
        if (value.includes('`')) throw Error('UNSUPPORTED_IDENTIFIER');
        return '`' + value + '`';
    }
    return '"' + value.replaceAll('"', '""') + '"';
}

export function describedColumns({ rows, truncated }: Awaited<ReturnType<typeof query>>) {
    if (truncated) throw Error('RESULT_SCHEMA_TOO_LARGE');
    if (!rows.length) throw Error('INVALID_RESPONSE');
    return rows.map(([name, type, nullable]) => {
        if (typeof name !== 'string' || !name || typeof type !== 'string' || !type || (nullable !== 'YES' && nullable !== 'NO'))
            throw Error('INVALID_RESPONSE');
        return { name, type, nullable: nullable === 'YES' };
    });
}

// Only the host can authorize a write. Its SQL grammar is the permission boundary.
// Reject missing flags, stacked statements, output clauses and calls outside the
// supported aggregate set here as well, before submitting the HTTP request.
function checkStatement(sql: string, readOnly: boolean) {
    if (readOnly === false) return;
    if (readOnly !== true || !/^\s*(SELECT|SHOW|DESC|DESCRIBE)\b/i.test(sql)) throw Error('SQL_READ_ONLY');
    const token = /\s+|"(?:[^"\\\p{Cc}]|"")*"|'(?:[^'\\\p{Cc}]|'')*'|[a-z_][a-z_0-9]*|\d+|[.,;()*<>=!]/giuy;
    let previous = '';
    while (token.lastIndex < sql.length) {
        const part = token.exec(sql)?.[0];
        if (!part) throw Error('SQL_READ_ONLY');
        if (!part.trim()) continue;
        if (
            previous === ';' ||
            /^(INTO|NEXT|INSERT|UPDATE|DELETE|MERGE|COPY|CREATE|DROP|ALTER|TRUNCATE|CALL)$/i.test(part) ||
            (part === '(' && !/^(COUNT|SUM|AVG|MIN|MAX)$/i.test(previous))
        )
            throw Error('SQL_READ_ONLY');
        previous = part;
    }
}

// Older HTTP handlers silently ignore format_null_as_str. Verify the wire
// encoding before exposing a connection or running a user's statement.
async function checkCompatibility(remote: Remote, signal: AbortSignal, request?: DriverNetwork['fetch']) {
    const { rows } = await query(remote, "SELECT 1, CAST(NULL AS Nullable(String)), 'NULL'", undefined, 1, signal, false, request);
    const row = rows[0];
    if (row?.length !== 3 || (row[0] !== 1 && row[0] !== '1') || row[1] !== null || row[2] !== 'NULL')
        throw Error('REMOTE_SERVER_INCOMPATIBLE');
}

export const test: Driver['test'] = (options, signal, network) => checkCompatibility(configuration(options), signal, network?.fetch);

export const open: Driver['open'] = async (options, opened, network): Promise<DriverConnection> => {
    const remote = configuration(options);
    await checkCompatibility(remote, opened, network?.fetch);
    const lifetime = new AbortController();
    const run = (sql: string, database: string | undefined, limit: number, signal: AbortSignal, mayWrite = false) =>
        query(remote, sql, database, limit, AbortSignal.any([signal, lifetime.signal]), mayWrite, network?.fetch);

    async function names(sql: string, database: string | undefined, signal: AbortSignal) {
        const result = await run(sql, database, 25000, signal);
        if (result.truncated) throw Error('CATALOG_TOO_LARGE');
        return result.rows.map(([name]) => String(name));
    }

    const streams = new Map<string, { iterator: ReturnType<typeof pages>; abort: AbortController }>();
    async function read(cursor: string, signal: AbortSignal) {
        const item = streams.get(cursor);
        if (!item) throw Error('CURSOR_EXPIRED');
        const cancel = () => item.abort.abort();
        signal.addEventListener('abort', cancel, { once: true });
        try {
            if (signal.aborted) cancel();
            const frame = await item.iterator.next();
            if (!frame.done) return { ...frame.value, cursor };
            streams.delete(cursor);
            return frame.value;
        } catch (error) {
            streams.delete(cursor);
            throw error;
        } finally {
            signal.removeEventListener('abort', cancel);
        }
    }
    const types = new Map(
        Object.entries({ int64: 'BIGINT', float64: 'DOUBLE', boolean: 'BOOLEAN', string: 'STRING', date: 'DATE', datetime: 'TIMESTAMP' }),
    );
    return {
        openSqlStream({ sql, database, limit, readOnly }, signal) {
            checkStatement(sql, readOnly);
            const cursor = randomUUID(),
                abort = new AbortController();
            const iterator = pages(
                remote,
                sql,
                database,
                limit ?? Number.MAX_SAFE_INTEGER,
                AbortSignal.any([abort.signal, lifetime.signal]),
                !readOnly,
                network?.fetch,
                true,
            );
            streams.set(cursor, { iterator, abort });
            return read(cursor, signal);
        },
        readSqlStream({ cursor }, signal) {
            return read(cursor, signal);
        },
        async closeSqlStream({ cursor }) {
            const stream = streams.get(cursor);
            streams.delete(cursor);
            stream?.abort.abort();
            await stream?.iterator.return({ columns: [], rows: [], truncated: false });
        },
        async renameTable({ database, table, nextName }, signal) {
            await run('ALTER TABLE ' + identifier(table) + ' RENAME TO ' + identifier(nextName), database, 1, signal, true);
        },
        async createTable({ database, table, columns, preview }, signal) {
            const sql =
                'CREATE TABLE ' +
                identifier(table) +
                ' (' +
                columns
                    .map((c) => {
                        const type = types.get(c.type);
                        if (!type) throw Error('INVALID_REQUEST');
                        return identifier(c.name) + ' ' + type + (c.nullable ? ' NULL' : ' NOT NULL');
                    })
                    .join(', ') +
                ')';
            if (!preview) await run(sql, database, 1, signal, true);
            return sql;
        },
        async appendRows({ database, table, columns, rows }, signal) {
            // Encode text as hex, independent of SQL string escape settings.
            const values = rows.map((row) => {
                if (row.length !== columns.length) throw Error('INVALID_REQUEST');
                return (
                    '(' +
                    row
                        .map((v) =>
                            v === null
                                ? 'NULL'
                                : typeof v === 'string'
                                  ? "to_string(from_hex('" + Buffer.from(v).toString('hex') + "'))"
                                  : String(v),
                        )
                        .join(',') +
                    ')'
                );
            });
            const result = await run(
                'INSERT INTO ' +
                    identifier(table) +
                    ' (' +
                    columns.map((c) => identifier(c.name)).join(',') +
                    ') VALUES ' +
                    values.join(','),
                database,
                1,
                signal,
                true,
            );
            return result.affectedRows ?? rows.length;
        },
        capabilities: () => features,
        async listDatabases(_, signal) {
            const databases = await names('SHOW DATABASES', undefined, signal);
            const preferred = databases.indexOf(remote.database ?? 'default');
            if (preferred > 0) databases.unshift(...databases.splice(preferred, 1));
            return databases.map((database) => ({ database }));
        },
        listTables({ database }, signal) {
            // SHOW TABLES excludes views in Databend 1.2. Both kinds are visible
            // in system.tables under the SQL identity and catalog of this request.
            return names(
                'SELECT name FROM system.tables WHERE catalog = CURRENT_CATALOG() AND database = CURRENT_DATABASE() ORDER BY name',
                database,
                signal,
            );
        },
        async describeTable({ database, table }, signal) {
            const result = await run('DESCRIBE TABLE ' + identifier(table), database, 10000, signal);
            return describedColumns(result);
        },
        async scan({ database, table, offset, limit, columns }, signal) {
            if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
                throw Error('INVALID_PAGE');
            const projection = columns?.map(identifier).join(', ') ?? '*';
            const result = await run(
                'SELECT ' + projection + ' FROM ' + identifier(table) + ' LIMIT ' + (limit + 1) + ' OFFSET ' + offset,
                database,
                limit,
                signal,
            );
            const rows = result.rows.map((row) => Object.fromEntries(result.columns.map((column, i) => [column.name, row[i]])));
            // Object keys are repeated by the Explorer wire shape and may dominate the payload.
            let bytes = 0;
            const count = rows.findIndex((row) => (bytes += Buffer.byteLength(JSON.stringify(row)) + 1) > 3 * 1024 * 1024);
            if (count === 0) throw Error('RESULT_ROW_TOO_LARGE');
            if (count > 0) rows.length = count;
            return { rows, nextOffset: offset + rows.length, hasMore: result.truncated || count > 0 };
        },
        executeSql({ sql, database, limit, readOnly }, signal) {
            if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw Error('INVALID_PAGE');
            checkStatement(sql, readOnly);
            // The host authorizes the statement. Databend's HTTP handler parses
            // one statement; we never split batches or resubmit a statement.
            return run(sql, database, limit, signal, !readOnly);
        },
        async close() {
            lifetime.abort();
            await Promise.all([...streams.values()].map((s) => s.iterator.return({ columns: [], rows: [], truncated: false })));
            streams.clear();
        },
    };
};
