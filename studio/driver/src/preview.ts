import type { DriverNetwork } from '@getdory/driver-protocol';

// The App Kit preview exercises the real HTTP parser without accessing a network.
export const fixture: DriverNetwork = {
    async fetch(url, init) {
        if (new URL(url).pathname !== '/v1/query') return new Response(null, { status: 204 });
        const { sql, session } = JSON.parse(String(init?.body));
        function result(names: string[], data: (string | null)[][]) {
            return Response.json({ id: 'preview', state: 'Succeeded', schema: names.map((name) => ({ name, type: 'String' })), data });
        }
        if (sql.startsWith('SELECT 1,')) return result(['one', 'empty', 'literal'], [['1', null, 'NULL']]);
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
