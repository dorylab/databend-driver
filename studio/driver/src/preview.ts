import type { DriverNetwork } from '@getdory/driver-protocol';

// The App Kit preview exercises the real HTTP parser without accessing a network.
export const fixture: DriverNetwork = {
    async fetch(url, init) {
        if (new URL(url).pathname === '/v1/upload_to_stage' && init?.body instanceof ReadableStream) {
            const reader = init.body.getReader();
            const first = await reader.read();
            const filename = /filename="([^"]+)"/.exec(new TextDecoder().decode(first.value))?.[1];
            while (!(await reader.read()).done) {
                /* discard preview bytes */
            }
            return Response.json({ state: 'SUCCESS', files: [filename] });
        }
        if (new URL(url).pathname !== '/v1/query') return new Response(null, { status: 204 });
        const { sql, session } = JSON.parse(String(init?.body));
        function result(names: string[], data: (string | null)[][]) {
            return Response.json({ id: 'preview', state: 'Succeeded', schema: names.map((name) => ({ name, type: 'String' })), data });
        }
        if (sql.startsWith('SELECT 1,')) return result(['one', 'empty', 'literal'], [['1', null, 'NULL']]);
        if (sql.startsWith('SELECT version()')) return result(['version', 'role', 'database'], [['Preview', 'analyst', 'demo']]);
        if (sql === 'SHOW FILE FORMATS') return result(['name', 'format_options'], []);
        if (sql === 'SHOW STAGES') return result(['name'], [['samples']]);
        if (sql.includes('FROM LIST_STAGE(')) {
            const exact = / WHERE name = '([^']+)'/.exec(sql)?.[1];
            const prefix = /location => '@[^/']+\/([^']*)'/.exec(sql)?.[1] ?? '';
            const files = exact ? [exact] : ['orders.csv', 'archive/orders.csv'].filter((name) => name.startsWith(prefix));
            return result(
                ['name', 'size', 'modified', 'md5'],
                files.map((name) => [name, '49', '2026-03-12 10:04:00', null]),
            );
        }
        if (sql.includes('FROM INFER_SCHEMA('))
            return result(
                ['name', 'type', 'nullable'],
                [
                    ['column_1', 'BIGINT', '0'],
                    ['column_2', 'VARCHAR', '1'],
                ],
            );
        if (sql.startsWith('SELECT $1, $2 FROM'))
            return result(
                ['$1', '$2'],
                [
                    ['id', 'label'],
                    ['101', 'Boston'],
                    ['102', 'Tokyo'],
                    ['103', 'Berlin'],
                ],
            );
        if (sql.includes('FROM FUSE_SNAPSHOT('))
            return result(
                ['id', 'time', 'rows', 'bytes'],
                [
                    ['a'.repeat(32), '2026-03-12 10:04:00', '3', '492'],
                    ['b'.repeat(32), '2026-03-11 14:18:00', '2', '407'],
                ],
            );
        if (sql.startsWith('SELECT 1 FROM ') && sql.includes('HAVING COUNT(*)')) return result(['1'], []);
        if (sql.startsWith('SELECT l.*, r.*,')) {
            const forward = sql.indexOf('b'.repeat(32)) < sql.indexOf('a'.repeat(32));
            const empty = [null, null],
                added = ['103', 'Berlin'];
            return result(
                ['id', 'label', 'id', 'label', 'added', 'removed', 'modified'],
                [forward ? [...empty, ...added, '1', '0', '0'] : [...added, ...empty, '0', '1', '0']],
            );
        }
        if (sql.startsWith('SELECT *') && sql.includes(' AT (SNAPSHOT'))
            return result(
                ['id', 'label'],
                [
                    ['101', 'Boston'],
                    ['102', 'Tokyo'],
                    ['103', 'Berlin'],
                ].slice(0, sql.includes('a'.repeat(32)) ? 3 : 2),
            );
        if (sql.startsWith('CREATE TABLE')) return result([], []);
        if (sql.startsWith('COPY INTO')) return result(['File', 'Rows_loaded', 'Errors_seen'], [['orders.csv', '3', '0']]);
        if (sql.includes('FROM COPY_HISTORY(')) return result(['file_name'], [['orders.csv']]);
        if (sql === 'SHOW DATABASES') return result(['database'], [['demo'], ['archive']]);
        if (sql.startsWith('SELECT name FROM system.tables'))
            return result(['name'], session.database === 'archive' ? [['history']] : [['customers'], ['orders']]);
        if (sql.startsWith('DESCRIBE TABLE'))
            return result(
                ['name', 'type', 'nullable'],
                [
                    ['id', 'UInt64', 'NO'],
                    ['label', 'String', 'YES'],
                ],
            );
        const page = /^SELECT \* FROM "([a-z]+)" LIMIT (\d+) OFFSET (\d+)$/.exec(sql);
        if (!page) throw Error('UNSUPPORTED_PREVIEW_QUERY');
        const [, table, count, start] = page;
        return result(
            ['id', 'label'],
            Array.from({ length: Math.max(0, Math.min(+count, 73 - Number(start))) }, (_, i) => [
                String(+start + i + 1),
                table + ' ' + (+start + i + 1),
            ]),
        );
    },
};
