import { tableContinuationSchema, tableMetadata, tableResultPage } from '@getdory/app-protocol/driver';
import { z } from 'zod';
import type { Result } from '../../shared/studio';
import { describedColumns, identifier } from './engine/index';

type Read = (sql: string, limit: number, database: string) => Promise<Result>;
const name = z
    .string()
    .min(1)
    .max(1024)
    .refine(
        (value) =>
            !!value.trim() && !/[\\\p{Cc}\p{Bidi_Control}]/u.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value),
    );
const source = z.strictObject({ table: name, database: name.optional() });
const scalar = z.union([
    z.null(),
    z.boolean(),
    z.string().max(4096),
    z.number().refine((v) => !Number.isInteger(v) || Number.isSafeInteger(v)),
]);
const selection = source.extend({
    // z.record omits __proto__ entries. Reject them before parsing to avoid dropping a predicate silently.
    filter: z
        .unknown()
        .refine((value) => !value || !Object.hasOwn(value, '__proto__'))
        .pipe(z.record(name, scalar))
        .refine((values) => Object.keys(values).length <= 64)
        .default({}),
    doryPage: tableContinuationSchema.optional(),
});
const measure = z
    .strictObject({
        op: z.enum(['sum', 'avg', 'min', 'max', 'count']),
        column: name.optional(),
        as: name,
    })
    .refine((m) => m.op === 'count' || m.column !== undefined);
const aggregate = selection.extend({ groupBy: z.array(name).max(64).default([]), measures: z.array(measure).min(1).max(64) });
const detail = selection.extend({ columns: z.array(name).min(1).max(512).optional() });
const rowLimit = 5000;

// All SQL fragments are generated here. Hex literals preserve arbitrary UTF-8 text independently of escaping settings.
function comparison(value: z.infer<typeof scalar>) {
    if (value === null) return ' IS NULL';
    if (typeof value === 'string') return " = to_string(from_hex('" + Buffer.from(value).toString('hex') + "'))";
    return ' = ' + String(value);
}

// Only trust the active database's current snapshot, never an ID supplied by a caller.
// Views and empty tables rely on the SDK's digest of the ordered result for continuation checks.
async function currentSnapshot(read: Read, database: string, table: string) {
    const engines = await read(
        'SELECT engine FROM system.tables WHERE catalog = CURRENT_CATALOG() AND database = CURRENT_DATABASE() AND name' + comparison(table),
        1,
        database,
    );
    if (engines.truncated || engines.rows.length !== 1 || typeof engines.rows[0][0] !== 'string') throw Error('INVALID_RESPONSE');
    if (engines.rows[0][0] !== 'FUSE') return;
    const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
    const current = await read(
        'SELECT snapshot_id FROM FUSE_SNAPSHOT(' + quote(database) + ',' + quote(table) + ') ORDER BY timestamp DESC LIMIT 1',
        1,
        database,
    );
    if (!current.rows.length) return;
    const id = current.rows[0][0];
    if (current.truncated || typeof id !== 'string' || !/^[0-9a-f]{32}$/i.test(id)) throw Error('INVALID_RESPONSE');
    return id;
}

export async function analysis(
    method: 'describeMetadata' | 'sqlRead_rows' | 'sqlRead_analyze',
    args: Record<string, unknown>,
    defaultDatabase: string,
    read: Read,
) {
    const input =
        method === 'describeMetadata'
            ? { method, ...source.parse(args) }
            : method === 'sqlRead_rows'
              ? { method, ...detail.parse(args) }
              : { method, ...aggregate.parse(args) };
    const database = input.database ?? name.parse(defaultDatabase);
    const table = input.table;
    const fields = describedColumns(await read('DESCRIBE TABLE ' + identifier(table), 10000, database));
    if (input.method === 'describeMetadata') {
        if (fields.length > 512) throw Error('RESULT_SCHEMA_TOO_LARGE');
        return tableMetadata({ columns: fields, coverage: 'complete', origin: 'declared' });
    }

    const known = new Set(fields.map((field) => field.name));
    function column(key: string) {
        if (!known.has(key)) throw Error('INVALID_REQUEST');
        return identifier(key);
    }
    const dimensions = 'groupBy' in input ? input.groupBy : (input.columns ?? fields.map((field) => name.parse(field.name)));
    const measures = 'measures' in input ? input.measures : [];
    const output = [...dimensions, ...measures.map((m) => m.as)];
    if (new Set(output).size !== output.length) throw Error('INVALID_REQUEST');
    const projection = [
        ...dimensions.map(column),
        ...measures.map((m) => m.op.toUpperCase() + '(' + (m.column ? column(m.column) : '*') + ') AS ' + identifier(m.as)),
    ];
    const where = Object.keys(input.filter)
        .sort()
        .map((key) => column(key) + comparison(input.filter[key]));
    const positions = dimensions.map((_, i) => i + 1).join(', ');
    const snapshot = await currentSnapshot(read, database, table);
    // Aggregate in Databend before applying the output bound. All distinguishing values
    // participate in ORDER BY, so equal sort keys cannot move different records between pages.
    const sql = [
        'SELECT ' + projection.join(', '),
        'FROM ' + identifier(database) + '.' + identifier(table),
        snapshot && "AT (SNAPSHOT => '" + snapshot + "')",
        where.length && 'WHERE ' + where.join(' AND '),
        measures.length && positions && 'GROUP BY ' + positions,
        positions && 'ORDER BY ' + positions,
        'LIMIT ' + (rowLimit + 1),
    ]
        .filter(Boolean)
        .join(' ');
    const result = await read(sql, rowLimit, database);
    if (result.columns.length !== output.length || result.columns.some((c, i) => c.name !== output[i])) throw Error('INVALID_RESPONSE');
    // Bound the expanded object representation as well as the compact Databend wire result.
    const rows: Record<string, unknown>[] = [];
    let bytes = 0;
    for (const values of result.rows) {
        const row = Object.fromEntries(output.map((key, i) => [key, values[i]]));
        bytes += Buffer.byteLength(JSON.stringify(row));
        if (bytes > 8 * 1024 * 1024) break;
        rows.push(row);
    }
    return tableResultPage({
        columns: result.columns,
        rows,
        identity: { method, sql },
        doryPage: input.doryPage,
        replayable: true,
        partial: result.truncated || rows.length < result.rows.length,
    });
}
