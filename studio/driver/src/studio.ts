import { z } from 'zod';
import type { DriverNetwork } from '@getdory/app-protocol';
import type { ConnectionInfo, Field, Inspection, Receipt, Result, Snapshot, SourceFile } from '../../shared/studio';
import { configuration, identifier } from './engine/index';
import { query } from './engine/http';
import { analysis } from './analysis';
import { compareSnapshots } from './diff';
import { stage, uploadSession } from './upload';

export const methods = [
    'describeMetadata',
    'sqlRead_analyze',
    'sqlRead_rows',
    'sqlRead_info',
    'sqlRead_csvFormats',
    'sqlRead_stages',
    'sqlRead_files',
    'sqlRead_inspect',
    'sqlRead_snapshots',
    'sqlRead_snapshot',
    'sqlRead_diff',
    'sqlRead_history',
    'sqlWrite_create',
    'sqlWrite_copy',
    'sqlWrite_restore',
    'sqlWrite_beginUpload',
    'sqlWrite_chunk',
    'sqlWrite_finishUpload',
    'sqlWrite_cancelUpload',
];
const label = z
    .string()
    .min(1)
    .max(1024)
    .refine((value) => value.trim().length > 0 && !/[\\\p{Cc}]/u.test(value));
const path = label.refine((value) => value.split('/').every((part) => part && part !== '.' && part !== '..'));
const target = z.strictObject({ database: label, table: label });
const snap = target.extend({ snapshot: z.string().regex(/^[a-fA-F0-9]{32}$/) });
const count = z.string().regex(/^\d+$/);
const file = z.strictObject({
    stage,
    path,
    size: count,
    modified: z.string(),
    checksum: z.string(),
    format: z.enum(['PARQUET', 'CSV', 'NDJSON']),
    header: z.boolean(),
    csvFormat: z.strictObject({ name: label, options: z.string().max(4096) }).optional(),
});
const dtype = z
    .string()
    .trim()
    .toUpperCase()
    .regex(
        /^(?:(?:TINYINT|SMALLINT|INT|INTEGER|BIGINT)(?: UNSIGNED)?|U?INT(?:8|16|32|64)|FLOAT(?:32|64)?|DOUBLE|BOOLEAN|VARCHAR|STRING|TIMESTAMP|DATE|VARIANT|DECIMAL\(\s*\d{1,2}\s*,\s*\d{1,2}\s*\))$/,
    );
const column = z.strictObject({ name: label, type: dtype, nullable: z.boolean() });
const columns = z.array(column).min(1).max(256);
const mapping = z
    .array(column.extend({ source: label }))
    .min(1)
    .max(256);
const quote = (value: string) => "'" + label.parse(value).replaceAll("'", "''") + "'";
const qualified = ({ database, table }: z.infer<typeof target>) => identifier(database) + '.' + identifier(table);
const location = (name: string) => quote('@' + name);
const bounded = z.int().nonnegative().max(10000000);
function unique(fields: Field[]) {
    if (new Set(fields.map((f) => f.name)).size !== fields.length) throw Error('INVALID_REQUEST');
}
function fieldType(type: string) {
    return dtype.safeParse(type).data ?? 'VARIANT';
}
function selectColumn(format: string, key: string) {
    if (format === 'CSV')
        return (
            '$' +
            z
                .string()
                .regex(/^[1-9]\d{0,2}$/)
                .parse(key)
        );
    if (format === 'NDJSON') return '$1[' + quote(key) + ']';
    return identifier(key);
}

export function workbench(config: Parameters<typeof configuration>[0], network: DriverNetwork) {
    const remote = configuration(config);
    const fetcher = network.fetch;
    const upload = uploadSession(remote, fetcher);
    const lifetime = new AbortController();

    async function dispatch(method: string, args: Record<string, unknown>, signal: AbortSignal) {
        const read = (sql: string, limit = 200, database?: string) => query(remote, sql, database, limit, signal, false, fetcher);
        async function write(sql: string, database: string): Promise<Receipt> {
            let queryId = '';
            try {
                const result = await query(remote, sql, database, 100, signal, true, fetcher, (id) => {
                    queryId = id;
                });
                return { queryId, status: 'done', result };
            } catch (e) {
                if (e instanceof Error && e.message === 'SQL_OUTCOME_UNKNOWN') return { queryId, status: 'unknown' };
                if (e instanceof Error && e.message === 'SQL_ERROR')
                    return {
                        queryId,
                        status: 'failed',
                        ...('errorCode' in e && typeof e.errorCode === 'number' ? { errorCode: e.errorCode } : {}),
                    };
                throw e;
            }
        }
        async function csvFormats() {
            const result = await read('SHOW FILE FORMATS', 1000);
            return result.rows.flatMap(([name, options]) =>
                typeof name === 'string' && typeof options === 'string' && /^TYPE\s*=\s*CSV\b/i.test(options) ? [{ name, options }] : [],
            );
        }
        async function files(name: string, offset: number, exact?: string, folder?: string): Promise<SourceFile[]> {
            const where = exact ? ' WHERE name = ' + quote(exact) : '';
            const result = await read(
                'SELECT name, size, last_modified, md5 FROM LIST_STAGE(location => ' +
                    location(name + (folder ? '/' + folder + '/' : '')) +
                    ')' +
                    where +
                    ' ORDER BY name LIMIT 101 OFFSET ' +
                    offset,
                101,
            );
            return result.rows.map(([path, size, modified, checksum]) => ({
                stage: name,
                path: String(path),
                size: String(size),
                modified: String(modified ?? ''),
                checksum: String(checksum ?? ''),
            }));
        }
        async function checkFile(input: z.infer<typeof file>) {
            if (input.csvFormat) {
                const selected = input.csvFormat;
                if (
                    input.header ||
                    input.format !== 'CSV' ||
                    !(await csvFormats()).some((item) => item.name === selected.name && item.options === selected.options)
                )
                    throw Error('CURSOR_EXPIRED');
            }

            const [current] = await files(input.stage, 0, input.path);
            if (
                !current ||
                current.path !== input.path ||
                current.size !== input.size ||
                current.modified !== input.modified ||
                current.checksum !== input.checksum
            )
                throw Error('CURSOR_EXPIRED');
        }
        switch (method) {
            case 'describeMetadata':
            case 'sqlRead_analyze':
            case 'sqlRead_rows':
                return analysis(method, args, remote.database ?? 'default', read);
            case 'sqlRead_info': {
                const { rows } = await read('SELECT version(), current_role(), current_database()', 1);
                const [version, role, database] = rows[0];
                return {
                    version: String(version),
                    role: String(role),
                    database: String(database),
                    warehouse: remote.warehouse ?? '',
                } satisfies ConnectionInfo;
            }
            case 'sqlRead_stages': {
                const result = await read('SHOW STAGES', 10000);
                if (result.truncated) throw Error('RESULT_SCHEMA_TOO_LARGE');
                return ['~', ...result.rows.map((row) => String(row[0])).filter((name) => name !== '~' && stage.safeParse(name).success)];
            }
            case 'sqlRead_csvFormats':
                return csvFormats();
            case 'sqlRead_files': {
                const input = z.strictObject({ stage, offset: bounded, path: path.optional(), folder: path.optional() }).parse(args);
                return files(input.stage, input.offset, input.path, input.folder);
            }
            case 'sqlRead_snapshots': {
                const { database, table, offset } = target.extend({ offset: bounded }).parse(args);
                const { rows } = await read(
                    'SELECT snapshot_id, timestamp, row_count, bytes_compressed FROM FUSE_SNAPSHOT(' +
                        quote(database) +
                        ',' +
                        quote(table) +
                        ') ORDER BY timestamp DESC LIMIT 101 OFFSET ' +
                        offset,
                    101,
                    database,
                );
                return rows.map(
                    ([id, time, rows, bytes]) =>
                        ({
                            id: String(id),
                            time: String(time),
                            rows: count.parse(String(rows)),
                            bytes: count.parse(String(bytes)),
                        }) satisfies Snapshot,
                );
            }
            case 'sqlRead_diff': {
                const input = snap
                    .extend({ baseline: snap.shape.snapshot, keys: z.array(label).min(1).max(8), offset: bounded })
                    .parse(args);
                const at = (id: string) => qualified(input) + ' AT (SNAPSHOT => ' + quote(id) + ')';
                return compareSnapshots(
                    (sql, limit) => read(sql, limit, input.database),
                    at(input.baseline),
                    at(input.snapshot),
                    input.keys,
                    input.offset,
                );
            }
            case 'sqlRead_snapshot':
            case 'sqlWrite_restore': {
                const restore = method === 'sqlWrite_restore';
                const input = restore ? snap.extend({ name: label, targetDatabase: label.optional() }).parse(args) : snap.parse(args);
                const sql = 'SELECT * FROM ' + qualified(input) + ' AT (SNAPSHOT => ' + quote(input.snapshot) + ')';
                if (!restore) return read(sql + ' LIMIT 50', 50, input.database);
                // Plain CREATE makes a concurrent name collision a hard error.
                return write(
                    'CREATE TABLE ' + identifier(label.parse(args.name)) + ' AS ' + sql,
                    label.optional().parse(args.targetDatabase) ?? input.database,
                );
            }
            case 'sqlRead_history': {
                const { database, table, path: name } = target.extend({ path }).parse(args);
                return read(
                    'SELECT file_name, content_length, last_modified, etag FROM COPY_HISTORY(' +
                        quote(table) +
                        ') WHERE file_name = ' +
                        quote(name) +
                        ' LIMIT 10',
                    10,
                    database,
                );
            }
            case 'sqlRead_inspect': {
                const input = file.parse(args);
                await checkFile(input);
                const from =
                    ' FROM ' +
                    location(input.stage) +
                    ' (FILE_FORMAT => ' +
                    quote(input.csvFormat?.name ?? input.format) +
                    ', FILES => (' +
                    quote(input.path) +
                    '))';
                let fields: Field[] = [];
                let manual = BigInt(input.size) > 100000000n;
                if (!manual) {
                    try {
                        const schema = await read(
                            'SELECT * FROM INFER_SCHEMA(location => ' +
                                quote('@' + input.stage + '/' + input.path) +
                                ', file_format => ' +
                                quote(input.csvFormat?.name ?? input.format) +
                                ', max_records_pre_file => 1000, max_file_count => 1) ORDER BY order_id',
                            256,
                        );
                        if (schema.truncated) throw Error('RESULT_SCHEMA_TOO_LARGE');
                        fields = schema.rows.map(([name, type, nullable]) => ({
                            name: String(name),
                            type: fieldType(String(type)),
                            nullable: nullable === true || nullable === '1' || nullable === 'true',
                        }));
                        manual = fields.length === 0 || schema.rows.some(([, type]) => !dtype.safeParse(type).success);
                    } catch (e) {
                        if (!(e instanceof Error && e.message === 'SQL_ERROR')) throw e;
                        manual = true;
                    }
                }
                const projection =
                    input.format === 'PARQUET'
                        ? '*'
                        : input.format === 'NDJSON'
                          ? fields.length && fields.every((f) => label.safeParse(f.name).success)
                              ? fields.map((f) => selectColumn('NDJSON', f.name) + ' AS ' + identifier(f.name)).join(', ')
                              : '$1'
                          : Array.from({ length: fields.length || 1 }, (_, i) => '$' + (i + 1)).join(', ');
                const sample: Result = await read('SELECT ' + projection + from + ' LIMIT 21', 21);
                if (input.format === 'PARQUET' && !fields.length)
                    fields = sample.columns.map((c) => ({
                        name: c.name,
                        type: fieldType(c.type.replace(/^Nullable\((.*)\)$/, '$1')),
                        nullable: true,
                    }));
                if (input.format === 'CSV' && input.header && sample.rows.length) {
                    const first = sample.rows.shift()!;
                    fields = fields.map((f, i) => ({ ...f, name: String(first[i] || f.name) }));
                    sample.columns = sample.columns.map((c, i) => ({ ...c, name: fields[i]?.name ?? c.name }));
                }
                return { fields, sample, manual } satisfies Inspection;
            }
            case 'sqlWrite_create': {
                const { database, table, fields, input } = target.extend({ fields: columns, input: file }).parse(args);
                await checkFile(input);
                unique(fields);
                const definitions = fields.map((c) => identifier(c.name) + ' ' + c.type + (c.nullable ? ' NULL' : ' NOT NULL'));
                return write('CREATE TABLE ' + identifier(table) + ' (' + definitions.join(', ') + ')', database);
            }
            case 'sqlWrite_copy': {
                const { database, table, input, fields } = target.extend({ input: file, fields: mapping }).parse(args);
                unique(fields);
                await checkFile(input);
                const description = await read('DESCRIBE TABLE ' + identifier(table), 10000, database);
                if (
                    description.truncated ||
                    fields.some(
                        (f) =>
                            !description.rows.some(
                                ([name, type, nullable]) =>
                                    name === f.name && String(type).toUpperCase() === f.type && f.nullable === (nullable === 'YES'),
                            ),
                    )
                )
                    throw Error('CURSOR_EXPIRED');
                const cols = fields.map((f) => identifier(f.name));
                const values = fields.map((f) => selectColumn(input.format, f.source));
                const format = input.csvFormat
                    ? 'FORMAT_NAME=' + quote(input.csvFormat.name)
                    : 'TYPE=' + input.format + (input.format === 'CSV' && input.header ? ' SKIP_HEADER=1' : '');
                const sql =
                    'COPY INTO ' +
                    identifier(table) +
                    ' (' +
                    cols.join(', ') +
                    ') FROM (SELECT ' +
                    values.join(', ') +
                    ' FROM ' +
                    location(input.stage) +
                    ') FILES=(' +
                    quote(input.path) +
                    ') FILE_FORMAT=(' +
                    format +
                    ') ON_ERROR=ABORT PURGE=FALSE FORCE=FALSE';
                return write(sql, database);
            }
            case 'sqlWrite_beginUpload': {
                // The multipart endpoint uses the login role and cannot take SQL session overrides.
                if (remote.role) {
                    const current = await query(
                        { ...remote, role: undefined },
                        'SELECT current_role()',
                        undefined,
                        1,
                        signal,
                        false,
                        fetcher,
                    );
                    if (current.rows[0]?.[0] !== remote.role) throw Error('ACCESS_DENIED');
                }
                return upload.call(method, args, signal);
            }
            case 'sqlWrite_chunk':
            case 'sqlWrite_finishUpload':
            case 'sqlWrite_cancelUpload':
                return upload.call(method, args, signal);
            default:
                throw Error('FORBIDDEN');
        }
    }
    return {
        async invoke({ method, args }: { method: string; args: Record<string, unknown> }, signal: AbortSignal) {
            try {
                return await dispatch(method, args, AbortSignal.any([signal, lifetime.signal]));
            } catch (e) {
                if (e instanceof z.ZodError) throw Error('INVALID_REQUEST');
                throw e;
            }
        },
        close() {
            lifetime.abort();
            upload.stop();
        },
    };
}
