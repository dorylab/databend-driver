import { useDory, useDoryContext, Button, Select, DataTable, ErrorState, Loading, Toolbar } from '@getdory/app-ui';
import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useState } from 'react';
import type { Result, Receipt, Destination } from '../../shared/studio';
import { useText } from './messages';

export function useCall() {
    const dory = useDory();
    return <T,>(method: string, args: Record<string, unknown>, signal?: AbortSignal) =>
        dory.driver.invoke<T>(method, args, { signal, timeoutMs: 310000 });
}
export function useWrite() {
    return useDoryContext().capabilities.includes('sql.write');
}
export function useDatabases() {
    const dory = useDory();
    return useQuery({
        queryKey: ['databases'],
        queryFn: ({ signal }) => dory.catalog.listDatabases({ signal }).then((items) => items.map((i) => i.database)),
    });
}
export function useTables(database: string, enabled = true) {
    const dory = useDory();
    return useQuery({
        queryKey: ['tables', database],
        enabled: enabled && !!database,
        queryFn: ({ signal }) => dory.catalog.listTables({ database }, { signal }),
    });
}
export function Pick({
    title,
    items,
    value,
    change,
    disabled = false,
    display,
    hideTitle = false,
}: {
    title: string;
    items: string[];
    value: string;
    change: (v: string) => void;
    disabled?: boolean;
    display?: (value: string) => string;
    hideTitle?: boolean;
}) {
    const t = useText();
    return (
        <label className="field">
            {!hideTitle && title}
            <Select aria-label={title} value={value} onValueChange={change} disabled={disabled || !items.length}>
                {!items.includes(value) && <option value="">{t('choose')}</option>}
                {items.map((v) => (
                    <option key={v} value={v}>
                        {display ? display(v) : v}
                    </option>
                ))}
            </Select>
        </label>
    );
}
export function Status({ state }: { state: { error: unknown; isFetching: boolean; refetch: () => unknown } }) {
    if (state.error) return <ErrorState error={state.error} retry={() => void state.refetch()} />;
    return state.isFetching ? <Loading inline /> : null;
}
export function Pager({ offset, set, more }: { offset: number; set: (v: number) => void; more: boolean }) {
    const t = useText();
    return offset || more ? (
        <Toolbar>
            <Button disabled={!offset} onClick={() => set(offset - 100)}>
                {t('previous')}
            </Button>
            {offset / 100 + 1}
            <Button disabled={!more} onClick={() => set(offset + 100)}>
                {t('next')}
            </Button>
        </Toolbar>
    ) : null;
}
export function Grid({ result }: { result: Result }) {
    const columns = result.columns.map(({ name }, i) => ({
        key: String(i),
        title: name,
        render: (v: unknown) => (v === null ? 'NULL' : String(v)),
    }));
    return <DataTable columns={columns} rows={result.rows.map((row) => Object.fromEntries(row.entries()))} />;
}
export function useOpen() {
    const dory = useDory();
    const [error, setError] = useState<unknown>();
    return {
        error,
        go: (view: string, params?: Record<string, string>) => {
            setError(undefined);
            void dory.workspace.openView({ view, params }).catch(setError);
        },
    };
}
export function ReceiptView({ receipt, destination, inputPath }: { receipt: Receipt; destination: Destination; inputPath?: string }) {
    const t = useText(),
        call = useCall(),
        open = useOpen();
    const canOpen = useDoryContext().availableBuiltinViews?.includes('dory.explorer');
    const history = useQuery({
        queryKey: ['history', destination, inputPath],
        enabled: false,
        queryFn: ({ signal }) => call<Result>('sqlRead_history', { ...destination, path: inputPath }, signal),
    });
    return (
        <section className="panel" role="status">
            <Toolbar>
                <strong>{t(receipt.status)}</strong>
                <code>
                    {destination.database}.{destination.table}
                </code>
                {canOpen && receipt.status === 'done' && <Button onClick={() => open.go('dory.explorer', destination)}>{t('open')}</Button>}
                {inputPath && <Button onClick={() => void history.refetch()}>{t('history')}</Button>}
            </Toolbar>
            {receipt.errorCode !== undefined && (
                <strong>
                    {t('errorCode')} · {receipt.errorCode}
                </strong>
            )}
            {receipt.queryId && <code>{receipt.queryId}</code>}
            {receipt.result?.rows.length ? (
                <Grid result={receipt.result} />
            ) : inputPath && receipt.status === 'done' ? (
                <p>{t('skipped')}</p>
            ) : null}
            <Status state={history} />
            {history.data && <Grid result={history.data} />}
            {!!open.error && <ErrorState error={open.error} />}
        </section>
    );
}
export function writeFailure(error: unknown): Receipt {
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : error instanceof Error ? error.message : '';
    const denied = ['ACCESS_DENIED', 'FORBIDDEN', 'INVALID_REQUEST', 'CURSOR_EXPIRED', 'SQL_ERROR', 'SQL_READ_ONLY'].includes(code);
    return { status: denied ? 'failed' : 'unknown', queryId: '' };
}

type StepLabel = Parameters<ReturnType<typeof useText>>[0];
export function ProgressSteps({
    title,
    steps,
    current,
    skipped,
}: {
    title: string;
    steps: StepLabel[];
    current: StepLabel;
    skipped?: StepLabel;
}) {
    const t = useText();
    const index = steps.indexOf(current);
    return (
        <ol className="steps" aria-label={title}>
            {steps.map((step, i) => {
                const complete = i < index && step !== skipped;
                return (
                    <li key={step} aria-current={current === step ? 'step' : undefined} data-complete={complete}>
                        <span>{complete ? <Check size={14} aria-hidden /> : i + 1}</span>
                        <strong>{t(step)}</strong>
                    </li>
                );
            })}
        </ol>
    );
}
