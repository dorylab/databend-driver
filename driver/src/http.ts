import { randomUUID } from 'node:crypto';
import type { Column, DriverNetwork } from '@getdory/app-protocol';

export interface Remote {
    endpoint: string;
    username: string;
    password: string;
    database?: string;
    warehouse?: string;
    role?: string;
}

type Page = {
    id: string;
    node_id?: string;
    schema?: { name: string; type: string }[];
    data?: (string | null)[][];
    state: string;
    error?: unknown;
    next_uri?: string;
    final_uri?: string;
    kill_uri?: string;
    stats?: { write_progress?: { rows: number } };
};
// Return a numeric error code only. Server text may contain SQL, data or credentials.
function sqlError(error: unknown) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    return Object.assign(Error('SQL_ERROR'), Number.isSafeInteger(code) ? { errorCode: code } : {});
}
const resultBytes = 2 * 1024 * 1024;
const pageBytes = 12 * 1024 * 1024;
export function originFor(remote: Remote) {
    const url = new URL(remote.endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
        throw Error('INVALID_ENDPOINT');
    return url.origin;
}

async function readPage(response: Response): Promise<Page> {
    if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401 || response.status === 403) throw Error('ACCESS_DENIED');
        throw Error('DATABEND_HTTP_ERROR');
    }
    if (!response.body) throw Error('INVALID_RESPONSE');
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > pageBytes) throw Error('DATABEND_PAGE_TOO_LARGE');
            parts.push(value);
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    const page = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!page || typeof page.id !== 'string' || !['Starting', 'Running', 'Failed', 'Succeeded'].includes(page.state))
        throw Error('INVALID_RESPONSE');
    return page;
}

// Databend encodes HTTP cells as strings. Keep high precision and structured
// values in the server's textual format, including UInt64, Decimal and Variant.
function decode(raw: string | null, type: string) {
    if (raw === null) return null;
    if (typeof raw !== 'string') throw Error('INVALID_RESPONSE');
    const base = type.replace(/^Nullable\((.*)\)$/i, '$1');
    if (/^Boolean$/i.test(base)) {
        if (raw === 'true' || raw === '1') return true;
        if (raw === 'false' || raw === '0') return false;
        throw Error('INVALID_RESPONSE');
    }
    if (/^(U?Int(8|16|32)|Float(32|64))$/i.test(base)) {
        const number = Number(raw);
        if (raw.trim() && Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number))) return number;
    }
    return raw;
}

export async function* pages(
    remote: Remote,
    sql: string,
    database: string | undefined,
    limit: number,
    signal: AbortSignal,
    mayWrite = false,
    fetchRequest: DriverNetwork['fetch'] = fetch,
    streaming = false,
    onQueryId?: (id: string) => void,
) {
    signal.throwIfAborted();
    const origin = originFor(remote);
    let id = String(randomUUID());
    onQueryId?.(id);
    const headers = new Headers({
        Authorization: 'Basic ' + Buffer.from(remote.username + ':' + remote.password).toString('base64'),
        'Content-Type': 'application/json',
        'X-DATABEND-QUERY-ID': id,
    });
    if (remote.warehouse) headers.set('X-DATABEND-WAREHOUSE', remote.warehouse);
    const cookies = new Map<string, string>();
    const path = () => '/v1/query/' + encodeURIComponent(id) + '/';

    async function request(url: string, method: string, abort: AbortSignal, body?: string) {
        let response: Response;
        try {
            response = await fetchRequest(origin + url, { method, headers, body, redirect: 'error', signal: abort });
        } catch (error) {
            abort.throwIfAborted();
            if (error instanceof Error && error.message === 'TLS_FAILED') throw error;
            throw Error('DATABEND_HTTP_ERROR');
        }
        const hint = response.headers.get('X-DATABEND-ROUTE-HINT');
        if (hint) headers.set('X-DATABEND-ROUTE-HINT', hint);
        for (const cookie of response.headers.getSetCookie()) {
            const item = cookie.split(';')[0];
            const at = item.indexOf('=');
            if (at > 0) cookies.set(item.slice(0, at), item);
        }
        if (cookies.size) headers.set('Cookie', [...cookies.values()].join('; '));
        return response;
    }

    async function end(action: 'kill' | 'final') {
        const abort = AbortSignal.timeout(2500);
        const url = path() + action;
        let response = await request(url, 'POST', abort);
        if (response.status === 405) {
            await response.body?.cancel();
            response = await request(url, 'GET', abort);
        }
        await response.body?.cancel();
        if (!response.ok && response.status !== 404) throw Error('DATABEND_CLEANUP_FAILED');
    }

    const columns: Column[] = [];
    let rows: (string | boolean | number | null)[][] = [];
    let total = 0;
    let retained = 0;
    let truncated = false;
    let affectedRows: number | undefined;
    let terminal = false;
    let finalized = false;
    const body = JSON.stringify({
        sql,
        session: { database: database ?? remote.database ?? 'default', role: remote.role, settings: { format_null_as_str: '0' } },
        pagination: { wait_time_secs: 1, max_rows_per_page: Math.min(limit + 1, 200), max_rows_in_buffer: 1024 },
    });

    try {
        let response = await request('/v1/query', 'POST', signal, body);
        for (;;) {
            const page = await readPage(response);
            if (page.state === 'Failed' && !page.id) {
                // Pre-execution SQL errors (e.g. an unavailable role) have no query handle.
                terminal = true;
                finalized = true;
                throw sqlError(page.error);
            }
            if (!/^[a-z0-9_-]{1,128}$/i.test(page.id)) throw Error('INVALID_RESPONSE');
            id = page.id;
            onQueryId?.(id);
            headers.set('X-DATABEND-QUERY-ID', id);
            if (page.node_id) headers.set('X-DATABEND-STICKY-NODE', page.node_id);
            terminal = page.state === 'Failed' || page.state === 'Succeeded';
            if (page.error || page.state === 'Failed') throw sqlError(page.error);
            if (
                columns.length &&
                page.schema?.length &&
                (page.schema.length !== columns.length ||
                    page.schema.some((field, i) => field.name !== columns[i].name || field.type !== columns[i].type))
            )
                throw Error('INVALID_RESPONSE');
            if (!columns.length && page.schema?.length) {
                for (const field of page.schema) {
                    if (typeof field.name !== 'string' || typeof field.type !== 'string') throw Error('INVALID_RESPONSE');
                    columns.push({ name: field.name, type: field.type });
                }
                if (columns.length > 512 || columns.some((field) => !field.name || field.name.length > 1024 || field.type.length > 1024))
                    throw Error('RESULT_SCHEMA_TOO_LARGE');
                retained = Buffer.byteLength(JSON.stringify(columns));
                if (retained > resultBytes) throw Error('RESULT_SCHEMA_TOO_LARGE');
            }
            for (const raw of page.data ?? []) {
                if (!Array.isArray(raw) || raw.length !== columns.length) throw Error('INVALID_RESPONSE');
                if (truncated || total >= limit) {
                    truncated = true;
                    break;
                }
                const row = raw.map((value, i) => decode(value, columns[i].type));
                retained += Buffer.byteLength(JSON.stringify(row)) + 1;
                if (retained > resultBytes) {
                    if (!rows.length) throw Error('RESULT_ROW_TOO_LARGE');
                    if (streaming) {
                        yield { columns, rows, truncated: false };
                        rows = [];
                        retained = Buffer.byteLength(JSON.stringify(columns)) + Buffer.byteLength(JSON.stringify(row)) + 1;
                        if (retained > resultBytes) throw Error('RESULT_ROW_TOO_LARGE');
                    } else {
                        truncated = true;
                        break;
                    }
                }
                total++;
                rows.push(row);
            }
            const writes = page.stats?.write_progress?.rows;
            if (writes !== undefined && Number.isSafeInteger(writes) && writes >= 0 && (writes > 0 || !columns.length))
                affectedRows = writes;
            if (truncated && !mayWrite) break;
            if (!page.next_uri || page.next_uri === path() + 'final') {
                if (!terminal && !page.next_uri) throw Error('INVALID_RESPONSE');
                if (page.next_uri && terminal) {
                    // Succeeded is authoritative. The remaining GET only releases
                    // the server handle; a lost cleanup response cannot undo a write.
                    const cleanup = await request(path() + 'final', 'GET', AbortSignal.timeout(2500)).catch(() => undefined);
                    finalized = !!cleanup?.ok;
                    await cleanup?.body?.cancel().catch(() => {});
                } else if (page.next_uri) {
                    const final = await readPage(await request(path() + 'final', 'GET', signal));
                    finalized = true;
                    terminal = final.state === 'Succeeded' || final.state === 'Failed';
                    if (final.error || final.state !== 'Succeeded') throw sqlError(final.error);
                    const writes = final.stats?.write_progress?.rows;
                    if (writes !== undefined && Number.isSafeInteger(writes) && writes >= 0 && (writes > 0 || !columns.length))
                        affectedRows = writes;
                } else if (!page.final_uri) {
                    finalized = terminal;
                }
                break;
            }
            const next = page.next_uri;
            if (!next.startsWith(path()) || !/^page\/\d+$/.test(next.slice(path().length))) throw Error('INVALID_RESPONSE');
            if (streaming && rows.length && !truncated) {
                yield { columns, rows, truncated: false };
                rows = [];
                retained = Buffer.byteLength(JSON.stringify(columns));
            }
            response = await request(next, 'GET', signal);
        }
    } catch (error) {
        if (error instanceof Error && error.message === 'ACCESS_DENIED') finalized = true;
        if (mayWrite && !terminal && !(error instanceof Error && error.message === 'ACCESS_DENIED')) throw Error('SQL_OUTCOME_UNKNOWN');
        throw error;
    } finally {
        // A fresh signal can release server resources after the user aborts.
        if (!finalized) {
            if (!terminal) await end('kill').catch(() => {});
            await end('final').catch(() => {});
        }
    }
    signal.throwIfAborted();
    return { columns, rows, truncated, ...(affectedRows !== undefined && { affectedRows }) };
}

export async function query(
    remote: Remote,
    sql: string,
    database: string | undefined,
    limit: number,
    signal: AbortSignal,
    mayWrite = false,
    fetchRequest?: DriverNetwork['fetch'],
    onQueryId?: (id: string) => void,
) {
    const result = await pages(remote, sql, database, limit, signal, mayWrite, fetchRequest, false, onQueryId).next();
    if (!result.done) throw Error('INVALID_RESPONSE');
    return result.value;
}
