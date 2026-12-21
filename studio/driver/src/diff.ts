import type { Result, RowChange, SnapshotDiff } from '../../shared/studio';
import { identifier } from './engine/index';

type Read = (sql: string, limit: number) => Promise<Result>;
const pageSize = 100;

// Both table expressions are constructed from validated identifiers and immutable snapshot IDs.
export async function compareSnapshots(read: Read, before: string, after: string, keys: string[], offset: number): Promise<SnapshotDiff> {
    const left = await read('SELECT * FROM ' + before + ' LIMIT 0', 1);
    const right = await read('SELECT * FROM ' + after + ' LIMIT 0', 1);
    const columns = right.columns.map((c) => c.name);
    if (
        !columns.length ||
        columns.length !== left.columns.length ||
        left.columns.some((c, i) => c.name !== columns[i] || c.type !== right.columns[i].type)
    )
        return { issue: 'differentSchema' };
    // The driver supports at most 512 result columns, including both sides and the three totals.
    if (columns.length > 254) return { issue: 'tooWide' };
    if (keys.some((k) => !columns.includes(k)) || new Set(keys).size !== keys.length) return { issue: 'invalidKey' };
    const ids = keys.map(identifier);
    // Validate over each entire snapshot. Duplicate keys would multiply rows in a full join.
    for (const source of [before, after]) {
        const invalid = await read(
            'SELECT 1 FROM ' +
                source +
                ' GROUP BY ' +
                ids.join(', ') +
                ' HAVING COUNT(*) > 1 OR ' +
                ids.map((k) => k + ' IS NULL').join(' OR ') +
                ' LIMIT 1',
            1,
        );
        if (invalid.rows.length) return { issue: 'invalidKey' };
    }
    const missingLeft = 'l.' + ids[0] + ' IS NULL';
    const missingRight = 'r.' + ids[0] + ' IS NULL';
    const changes = columns
        .filter((c) => !keys.includes(c))
        .map(identifier)
        .map((c) => 'l.' + c + ' IS DISTINCT FROM r.' + c);
    const totals = [missingLeft, missingRight, 'NOT (' + missingLeft + ' OR ' + missingRight + ')'].map(
        (condition) => 'SUM(IF(' + condition + ', 1, 0)) OVER ()',
    );
    const sql = [
        'SELECT l.*, r.*, ' + totals.join(', '),
        'FROM ' + before + ' AS l FULL OUTER JOIN ' + after + ' AS r ON ' + ids.map((k) => 'l.' + k + ' = r.' + k).join(' AND '),
        'WHERE ' + [missingLeft, missingRight, ...changes].join(' OR '),
        'ORDER BY ' + ids.map((k) => 'COALESCE(l.' + k + ', r.' + k + ')').join(', '),
        'LIMIT ' + (pageSize + 1) + ' OFFSET ' + offset,
    ].join(' ');
    const result = await read(sql, pageSize + 1);
    const width = columns.length;
    if (result.columns.length !== width * 2 + 3) throw Error('INVALID_RESPONSE');
    const keyIndex = columns.indexOf(keys[0]);
    const rows = result.rows.slice(0, pageSize).map((row): RowChange => {
        const before = row[keyIndex] === null ? null : row.slice(0, width);
        const after = row[width + keyIndex] === null ? null : row.slice(width, width * 2);
        return { kind: !before ? 'added' : !after ? 'removed' : 'modified', before, after };
    });
    const [added, removed, modified] = result.rows[0]?.slice(-3).map(String) ?? ['0', '0', '0'];
    return { columns, changes: rows, totals: { added, removed, modified }, more: result.truncated || result.rows.length > pageSize };
}
