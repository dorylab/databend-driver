import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Input, EmptyState } from '@getdory/app-ui';
import { ArrowLeft, ArrowRight, ArrowRightLeft, Clock3, GitCompareArrows, RefreshCw, Table2 } from 'lucide-react';
import type { Destination, Receipt, Result, Snapshot } from '../../shared/studio';
import { Grid, Pager, Pick, ProgressSteps, ReceiptView, Status, useCall, useDatabases, useTables, useWrite, writeFailure } from './common';
import { RowChanges } from './RowChanges';
import { useText } from './messages';

export function TimeTravel() {
    const dbs = useDatabases(),
        t = useText();
    const [db, setDB] = useState(''),
        [table, setTable] = useState('');
    const database = db || dbs.data?.[0] || '';
    const tables = useTables(database);
    const current = table || tables.data?.[0] || '';
    return (
        <Timeline key={JSON.stringify([database, current])} target={{ database, table: current }}>
            <div className="history-filters">
                <Pick
                    title={t('database')}
                    items={dbs.data ?? []}
                    value={database}
                    change={(v) => {
                        setDB(v);
                        setTable('');
                    }}
                />
                <Pick title={t('table')} items={tables.data ?? []} value={current} change={setTable} />
                <Status state={dbs} />
                <Status state={tables} />
                {tables.data && !tables.data.length && <small>{t('noTables')}</small>}
            </div>
        </Timeline>
    );
}

type Selection = { source: Snapshot; baseline?: Snapshot };
type View = { step: 'browseHistory' } | ({ step: 'compareVersions' | 'restore' } & Selection);

function usePreview(target: Destination, snapshot?: Snapshot) {
    const call = useCall();
    return useQuery({
        queryKey: ['snapshot', target, snapshot?.id],
        enabled: !!snapshot,
        queryFn: ({ signal }) => call<Result>('sqlRead_snapshot', { ...target, snapshot: snapshot?.id }, signal),
    });
}

function Timeline({ target, children }: { target: Destination; children: ReactNode }) {
    const [offset, setOffset] = useState(0);
    const [selected, setSelected] = useState('');
    const [keys, setKeys] = useState<string[]>();
    const [view, setView] = useState<View>({ step: 'browseHistory' });
    const t = useText(),
        call = useCall(),
        write = useWrite();
    const browsing = view.step === 'browseHistory';
    const workflow = useRef<HTMLElement>(null);
    useEffect(() => {
        workflow.current?.closest('main')?.scrollTo({ top: 0 });
    }, [view.step]);
    const history = useQuery({
        queryKey: ['snapshots', target, offset],
        enabled: browsing && !!target.table,
        queryFn: ({ signal }) => call<Snapshot[]>('sqlRead_snapshots', { ...target, offset }, signal),
    });
    const items = history.data?.slice(0, 100) ?? [];
    const source = browsing ? (items.find((s) => s.id === selected) ?? items[0]) : view.source;
    const preview = usePreview(target, source);
    const other = items.find((s) => s.id !== source?.id);
    const hasComparison = !browsing && !!view.baseline;
    function browse() {
        setSelected(source.id);
        setView({ step: 'browseHistory' });
    }
    const back = (
        <Button variant="outline" onClick={browse}>
            <ArrowLeft size={15} />
            {t('browseHistory')}
        </Button>
    );
    const restore = write && source && (
        <Button
            variant="primary"
            disabled={!preview.data || !!preview.error || preview.isFetching}
            onClick={() => setView({ step: 'restore', source, baseline: browsing ? undefined : view.baseline })}
        >
            {t('restore')}
            <ArrowRight size={15} />
        </Button>
    );
    return (
        <section className="stack workflow history-workflow" ref={workflow}>
            <ProgressSteps
                title={t('time')}
                steps={write ? ['browseHistory', 'compareOptional', 'restore'] : ['browseHistory', 'compareVersions']}
                current={view.step === 'compareVersions' && write ? 'compareOptional' : view.step}
                skipped={view.step === 'restore' && !hasComparison ? 'compareOptional' : undefined}
            />
            {browsing ? (
                <>
                    {children}
                    <section className="timeline">
                        <div className="stack">
                            <div className="section-heading">
                                <h2>{t('snapshots')}</h2>
                                <Button
                                    className="push"
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void history.refetch()}
                                    disabled={!target.table || history.isFetching}
                                >
                                    <RefreshCw size={14} />
                                    {t('refresh')}
                                </Button>
                            </div>
                            <Status state={history} />
                            <div className="list" key={offset}>
                                {items.map((s) => (
                                    <button
                                        key={s.id}
                                        className="version"
                                        aria-pressed={s.id === source.id}
                                        onClick={() => setSelected(s.id)}
                                    >
                                        <Clock3 size={15} />
                                        <span>
                                            {s.time}
                                            <small>
                                                {BigInt(s.rows).toLocaleString()} {t('rowUnit')} · {BigInt(s.bytes).toLocaleString()} B
                                            </small>
                                        </span>
                                    </button>
                                ))}
                            </div>
                            <Pager offset={offset} set={setOffset} more={(history.data?.length ?? 0) > 100} />
                        </div>
                        {history.data && !items.length && <EmptyState>{t('empty')}</EmptyState>}
                        {source && (
                            <div className="stack">
                                <div className="section-heading">
                                    <h2>{t('selectedSnapshot')}</h2>
                                    <code>{source.id}</code>
                                </div>
                                <SnapshotSummary snapshot={source} />
                                <Sample query={preview} />
                                <div className="section-heading">
                                    {other ? (
                                        <Button
                                            variant="outline"
                                            onClick={() => setView({ step: 'compareVersions', source, baseline: other })}
                                        >
                                            <GitCompareArrows size={16} />
                                            {t('compareVersions')}
                                        </Button>
                                    ) : (
                                        <small>{t('singleSnapshot')}</small>
                                    )}
                                    {write ? <div className="push">{restore}</div> : <small className="push">{t('readonly')}</small>}
                                </div>
                            </div>
                        )}
                    </section>
                </>
            ) : (
                <>
                    <div className="source-summary">
                        <Table2 size={17} />
                        <code>
                            {target.database}.{target.table}
                        </code>
                    </div>
                    {view.step === 'compareVersions' && view.baseline && (
                        <>
                            <Comparison
                                target={target}
                                source={view.source}
                                baseline={view.baseline}
                                items={items}
                                keys={keys}
                                setKeys={setKeys}
                                preview={preview}
                                change={(source, baseline) => setView({ step: 'compareVersions', source, baseline })}
                            />
                            <div className="step-actions">
                                {back}
                                {restore}
                            </div>
                        </>
                    )}
                    {view.step === 'restore' && write && (
                        <Restore
                            target={target}
                            snapshot={view.source}
                            browse={browse}
                            back={() => (view.baseline ? setView({ ...view, step: 'compareVersions' }) : browse())}
                        />
                    )}
                </>
            )}
        </section>
    );
}

function SnapshotSummary({ snapshot }: { snapshot: Snapshot }) {
    const t = useText();
    return (
        <div className="source-summary">
            <Clock3 size={16} />
            <strong>{snapshot.time}</strong>
            <small>
                {BigInt(snapshot.rows).toLocaleString()} {t('rowUnit')} · {BigInt(snapshot.bytes).toLocaleString()} B
            </small>
        </div>
    );
}

function Sample({ query, label }: { query: ReturnType<typeof usePreview>; label?: string }) {
    const t = useText();
    return (
        <>
            <div className="section-heading">
                <strong>{label ?? t('preview')}</strong>
                {query.data && (
                    <small>
                        {t('sampleRows')} · {query.data.rows.length}
                    </small>
                )}
                <Status state={query} />
            </div>
            {query.data && <Grid result={query.data} />}
        </>
    );
}

function Comparison({
    target,
    source,
    baseline,
    items,
    keys,
    setKeys,
    preview,
    change,
}: {
    target: Destination;
    source: Snapshot;
    baseline: Snapshot;
    items: Snapshot[];
    keys?: string[];
    setKeys: (keys: string[]) => void;
    preview: ReturnType<typeof usePreview>;
    change: (source: Snapshot, baseline: Snapshot) => void;
}) {
    const t = useText();
    const [samples, setSamples] = useState(false);
    const reference = usePreview(target, samples ? baseline : undefined);
    const choices = items.filter((s) => s.id !== source.id);
    return (
        <>
            <div className="section-heading">
                <h2>{t('compareVersions')}</h2>
                <small>{t('deltaHint')}</small>
                <Button className="push" variant="outline" size="sm" onClick={() => change(baseline, source)}>
                    <ArrowRightLeft size={15} />
                    {t('swap')}
                </Button>
            </div>
            <div className="comparison">
                <Pick
                    title={t('baseline')}
                    value={baseline.id}
                    items={choices.map((s) => s.id)}
                    display={(id) => choices.find((s) => s.id === id)?.time + ' · ' + id.slice(-8)}
                    change={(id) => {
                        const match = choices.find((s) => s.id === id);
                        if (match) change(source, match);
                    }}
                />
                <div className="field">
                    <span>{t('selectedSnapshot')}</span>
                    <div className="stamp">
                        <Clock3 size={15} />
                        {source.time} · {source.id.slice(-8)}
                    </div>
                </div>
            </div>
            <div className="mapping differences">
                <table>
                    <thead>
                        <tr>
                            <th>{t('metric')}</th>
                            <th>{t('baseline')}</th>
                            <th>{t('selectedSnapshot')}</th>
                            <th>{t('change')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {(['rows', 'bytes'] as const).map((key) => {
                            const left = BigInt(baseline[key]),
                                right = BigInt(source[key]),
                                diff = right - left;
                            return (
                                <tr key={key}>
                                    <td>{t(key)}</td>
                                    <td>{left.toLocaleString()}</td>
                                    <td>{right.toLocaleString()}</td>
                                    <td>
                                        <strong>
                                            {diff > 0 ? '+' : ''}
                                            {diff.toLocaleString()}
                                        </strong>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            <div className="diff-layout">
                <div className="mode">
                    <Button size="sm" variant={samples ? 'outline' : 'primary'} aria-pressed={!samples} onClick={() => setSamples(false)}>
                        {t('rowChanges')}
                    </Button>
                    <Button size="sm" variant={samples ? 'primary' : 'outline'} aria-pressed={samples} onClick={() => setSamples(true)}>
                        {t('samples')}
                    </Button>
                </div>
                {samples ? (
                    <div className="comparison samples">
                        <div className="stack">
                            <Sample query={reference} label={t('baseline')} />
                        </div>
                        <div className="stack">
                            <Sample query={preview} label={t('selectedSnapshot')} />
                        </div>
                    </div>
                ) : preview.data ? (
                    <RowChanges
                        target={target}
                        source={source}
                        baseline={baseline}
                        columns={preview.data.columns.map((c) => c.name)}
                        keys={keys}
                        setKeys={setKeys}
                    />
                ) : (
                    <Status state={preview} />
                )}
            </div>
        </>
    );
}

function Restore({ target, snapshot, browse, back }: { target: Destination; snapshot: Snapshot; browse: () => void; back: () => void }) {
    const call = useCall(),
        t = useText(),
        cache = useQueryClient();
    const dbs = useDatabases();
    const [targetDatabase, setDatabase] = useState(target.database);
    const [name, setName] = useState(target.table + '_recovered');
    const destination = { database: targetDatabase, table: name.trim() };
    const same = destination.table === target.table && targetDatabase === target.database;
    const restore = useMutation({
        retry: false,
        mutationFn: async () =>
            call<Receipt>('sqlWrite_restore', { ...target, snapshot: snapshot.id, name: destination.table, targetDatabase }).catch(
                writeFailure,
            ),
        onSuccess: (receipt) => {
            if (receipt.status === 'done') void cache.invalidateQueries({ queryKey: ['tables', targetDatabase] });
        },
    });
    return (
        <>
            <div className="section-heading">
                <h2>{t('selectedSnapshot')}</h2>
                <code>{snapshot.id}</code>
            </div>
            <SnapshotSummary snapshot={snapshot} />
            {restore.data ? (
                <>
                    <ReceiptView receipt={restore.data} destination={destination} />
                    <div className="step-actions">
                        <Button variant="outline" onClick={browse}>
                            <ArrowLeft size={15} />
                            {t('browseHistory')}
                        </Button>
                        {restore.data.status === 'failed' && <Button onClick={() => restore.reset()}>{t('editTarget')}</Button>}
                    </div>
                </>
            ) : (
                <>
                    <div className="section-heading">
                        <h2>{t('destination')}</h2>
                        <small>{t('newOnly')}</small>
                    </div>
                    <div className="comparison">
                        <Pick
                            title={t('database')}
                            items={dbs.data ?? [target.database]}
                            value={targetDatabase}
                            change={setDatabase}
                            disabled={restore.isPending}
                        />
                        <label className="field">
                            {t('name')}
                            <Input value={name} disabled={restore.isPending} onChange={(e) => setName(e.target.value)} />
                        </label>
                    </div>
                    {same && <strong role="alert">{t('chooseNew')}</strong>}
                    <div className="source-summary">
                        <Table2 size={16} />
                        <code>
                            {target.database}.{target.table}
                        </code>
                        <ArrowRight size={16} />
                        <code>
                            {targetDatabase}.{destination.table || '…'}
                        </code>
                    </div>
                    <small>{t('restoreHint')}</small>
                    <div className="step-actions">
                        <Button variant="outline" disabled={restore.isPending} onClick={back}>
                            <ArrowLeft size={15} />
                            {t('back')}
                        </Button>
                        <Button
                            variant="primary"
                            disabled={!destination.table || same || restore.isPending}
                            onClick={() => restore.mutate()}
                        >
                            {t(restore.isPending ? 'restoring' : 'confirmRestore')}
                        </Button>
                    </div>
                </>
            )}
        </>
    );
}
