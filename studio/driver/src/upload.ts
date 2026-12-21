import type { DriverNetwork } from '@getdory/driver-protocol';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { originFor, type Remote } from './engine/http';

export const stage = z.string().regex(/^(?:~|[a-zA-Z_][a-zA-Z0-9_-]{0,254})$/);
const start = z.strictObject({
    stage,
    name: z
        .string()
        .max(240)
        .regex(/^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]*\.(?:csv|parquet|ndjson|jsonl)$/iu),
    size: z.int().positive(),
});
const token = z.strictObject({ id: z.uuid() });
const chunk = token.extend({
    offset: z.int().nonnegative(),
    data: z
        .string()
        .min(4)
        .max(512 * 1024)
        .base64(),
});

// A single multipart request per file. Backpressure from fetch limits the
// outstanding bytes, even if a tab is closed during a large transfer.
function startStream(remote: Remote, options: z.infer<typeof start>, fetcher: DriverNetwork['fetch']) {
    const id = randomUUID();
    const folder = 'dory/' + id;
    const boundary = 'dory-' + randomUUID();
    const prefix = Buffer.from(
        '--' +
            boundary +
            '\r\nContent-Disposition: form-data; name="file"; filename="' +
            options.name +
            '"\r\nContent-Type: application/octet-stream\r\n\r\n',
    );
    const suffix = Buffer.from('\r\n--' + boundary + '--\r\n');
    const stream = new TransformStream<Uint8Array, Uint8Array>();
    const writer = stream.writable.getWriter();
    const controller = new AbortController();
    const headers = new Headers({
        Authorization: 'Basic ' + Buffer.from(remote.username + ':' + remote.password).toString('base64'),
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
        'Content-Length': String(prefix.length + suffix.length + options.size),
        stage_name: options.stage,
        relative_path: folder,
    });
    if (remote.warehouse) headers.set('X-DATABEND-WAREHOUSE', remote.warehouse);
    const request = {
        method: 'PUT',
        headers,
        body: stream.readable,
        duplex: 'half',
        redirect: 'error',
        signal: controller.signal,
    } as const;
    const completed = fetcher(originFor(remote) + '/v1/upload_to_stage', request).then(async (response) => {
        if (!response.ok) {
            await response.body?.cancel();
            throw Error([401, 403].includes(response.status) ? 'ACCESS_DENIED' : 'SQL_OUTCOME_UNKNOWN');
        }
        const result = z.object({ state: z.literal('SUCCESS'), files: z.array(z.string()) }).parse(await response.json());
        if (!result.files.includes(options.name)) throw Error('SQL_OUTCOME_UNKNOWN');
    });
    function abort() {
        controller.abort();
        void writer.abort().catch(() => {});
    }
    // Attach a rejection handler now, even if the server rejects the headers
    // before the next chunk arrives.
    void completed.catch(abort);
    let offset = 0;
    return {
        id,
        abort,
        async init() {
            await writer.write(prefix);
        },
        async push(input: z.infer<typeof chunk>) {
            const bytes = Buffer.from(input.data, 'base64');
            if (input.offset !== offset || offset + bytes.length > options.size) throw Error('INVALID_REQUEST');
            await writer.write(bytes);
            offset += bytes.length;
            return { offset };
        },
        async finish() {
            if (offset !== options.size) throw Error('INVALID_REQUEST');
            await writer.write(suffix);
            await writer.close();
            await completed;
            return { path: folder + '/' + options.name };
        },
    };
}

export function uploadSession(remote: Remote, fetcher: DriverNetwork['fetch']) {
    let active: ReturnType<typeof startStream> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    function stop() {
        clearTimeout(timer);
        active?.abort();
        active = undefined;
    }
    async function call(method: string, args: Record<string, unknown>, signal: AbortSignal) {
        signal.throwIfAborted();
        if (method === 'sqlWrite_cancelUpload') {
            if (active?.id === token.parse(args).id) stop();
            return null;
        }
        if (busy) throw Error('INVALID_REQUEST');
        if (method === 'sqlWrite_beginUpload') {
            if (active) throw Error('INVALID_REQUEST');
            active = startStream(remote, start.parse(args), fetcher);
        } else if (!active || args.id !== active.id) throw Error('INVALID_REQUEST');
        busy = true;
        clearTimeout(timer);
        timer = setTimeout(stop, 120000);
        timer.unref();
        signal.addEventListener('abort', stop, { once: true });
        try {
            if (method === 'sqlWrite_beginUpload') {
                const stream = active;
                await stream.init();
                return { id: stream.id };
            }
            if (method === 'sqlWrite_chunk') return await active.push(chunk.parse(args));
            if (method !== 'sqlWrite_finishUpload') throw Error('INVALID_REQUEST');
            const result = await active.finish();
            clearTimeout(timer);
            active = undefined;
            return result;
        } catch (e) {
            stop();
            if (e instanceof Error && ['INVALID_REQUEST', 'ACCESS_DENIED'].includes(e.message)) throw e;
            throw Error('SQL_OUTCOME_UNKNOWN');
        } finally {
            busy = false;
            signal.removeEventListener('abort', stop);
        }
    }
    return { call, stop };
}
