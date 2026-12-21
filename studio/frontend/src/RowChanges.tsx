import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@getdory/app-ui';
import { ArrowRight, KeyRound, Minus, Pencil, Plus, X } from 'lucide-react';
import type { Destination, Result, Snapshot, SnapshotDiff } from '../../shared/studio';
import { Pick, Status, useCall } from './common';
import { useText } from './messages';

const icons = { added: Plus, removed: Minus, modified: Pencil };
const kinds = ['added', 'removed', 'modified'] as const;

function suggestedKey(columns: string[], table: string) {
    const names = ['id', table.toLowerCase() + '_id', table.toLowerCase().replace(/s$/, '') + '_id'];
    for (const name of names) {
        const candidate = columns.find((column) => column.toLowerCase() === name);
        if (candidate) return [candidate];
    }
    const ids = columns.filter((column) => /_id$/i.test(column));
    return ids.length === 1 ? ids : [];
}

export function RowChanges({
    target,
    source,
    baseline,
    columns,
    keys,
    setKeys,
}: {
    target: Destination;
    source: Snapshot;
    baseline: Snapshot;
    columns: string[];
    keys?: string[];
    setKeys: (keys: string[]) => void;
}) {
    const t = useText();
    const selected = keys ?? suggestedKey(columns, target.table);
    const big = BigInt(source.rows) + BigInt(baseline.rows) > 100000n;
    const [approved, setApproved] = useState('');
    const selection = JSON.stringify([baseline.id, source.id, selected]);
    const ready = selected.length > 0 && selected.every((k) => columns.includes(k));
    return (
        <>
            <div className="diff-controls">
                <div className="section-heading">
                    <KeyRound size={15} />
                    <strong>{t('rowKey')}</strong>
                </div>
                {(selected.length ? selected : ['']).map((key, i) => (
                    <div className="key-picker" key={i}>
                        <Pick
                            hideTitle
                            title={t('rowKey') + (i ? ' ' + (i + 1) : '')}
                            value={key}
                            items={columns.filter((c) => c === key || !selected.includes(c))}
                            change={(value) => {
                                const next = [...selected];
                                next[i] = value;
                                setKeys(next);
                            }}
                        />
                        {selected.length > 1 && (
                            <Button
                                size="sm"
                                variant="ghost"
                                aria-label={t('remove') + ' ' + key}
                                onClick={() => setKeys(selected.filter((_, j) => i !== j))}
                            >
                                <X size={15} />
                            </Button>
                        )}
                    </div>
                ))}
                {ready && selected.length < Math.min(8, columns.length) && (
                    <Button variant="outline" size="sm" onClick={() => setKeys([...selected, ''])}>
                        <Plus size={14} />
                        {t('addKey')}
                    </Button>
                )}
                {!ready && <small>{t('chooseKey')}</small>}
            </div>
            {ready &&
                (big && approved !== selection ? (
                    <div className="section-heading">
                        <small>{t('scanCost')}</small>
                        <Button size="sm" onClick={() => setApproved(selection)}>
                            {t('runDiff')}
                        </Button>
                    </div>
                ) : (
                    <Changes key={selection} target={target} baseline={baseline.id} snapshot={source.id} keys={selected} />
                ))}
        </>
    );
}

function Changes({ target, baseline, snapshot, keys }: { target: Destination; baseline: string; snapshot: string; keys: string[] }) {
    const t = useText(),
        call = useCall();
    const [pages, setPages] = useState([0]);
    const offset = pages[pages.length - 1];
    const params = { ...target, baseline, snapshot, keys, offset };
    const query = useQuery({
        queryKey: ['snapshotDiff', params],
        queryFn: ({ signal }) => call<SnapshotDiff>('sqlRead_diff', params, signal),
        staleTime: 60000,
        retry: false,
        refetchOnWindowFocus: false,
    });
    const data = query.data;
    if (!data || query.error) return <Status state={query} />;
    if ('issue' in data) return <p role="alert">{t(data.issue)}</p>;
    const order = [...keys, ...data.columns.filter((c) => !keys.includes(c))].map((c) => data.columns.indexOf(c));
    const last = offset + data.changes.length;
    return (
        <section className="stack row-changes">
            <div className="section-heading" role="status">
                {kinds.map((kind) => {
                    const Icon = icons[kind];
                    return (
                        <span key={kind} className="change-kind" data-kind={kind}>
                            <Icon size={14} />
                            {t(kind)} <strong>{BigInt(data.totals[kind]).toLocaleString()}</strong>
                        </span>
                    );
                })}
                <Status state={query} />
                {(offset > 0 || data.more) && (
                    <div className="section-heading push">
                        <Button size="sm" variant="outline" disabled={!offset} onClick={() => setPages(pages.slice(0, -1))}>
                            {t('previous')}
                        </Button>
                        <small>
                            {offset + 1}–{last}
                        </small>
                        <Button size="sm" variant="outline" disabled={!data.more} onClick={() => setPages([...pages, last])}>
                            {t('next')}
                        </Button>
                    </div>
                )}
            </div>
            {!data.changes.length ? (
                <small>{t('identical')}</small>
            ) : (
                <div className="dory-table diff-table">
                    <table aria-label={t('rowChanges')}>
                        <thead>
                            <tr>
                                <th>{t('change')}</th>
                                {order.map((i) => (
                                    <th key={i}>
                                        {keys.includes(data.columns[i]) && <KeyRound size={12} aria-label={t('rowKey')} />}{' '}
                                        {data.columns[i]}
                                    </th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {data.changes.map(({ kind, before, after }, index) => {
                                const Icon = icons[kind];
                                return (
                                    <tr key={index} data-kind={kind}>
                                        <td>
                                            <span className="change-kind">
                                                <Icon size={14} />
                                                {t(kind)}
                                            </span>
                                        </td>
                                        {order.map((i) => {
                                            const changed = before && after && before[i] !== after[i];
                                            return (
                                                <td key={i} className={changed ? 'changed' : undefined}>
                                                    {changed ? (
                                                        <div className="change-pair">
                                                            <del aria-label={t('baseline')}>
                                                                <Value value={before[i]} />
                                                            </del>
                                                            <ArrowRight size={14} aria-hidden />
                                                            <strong aria-label={t('selectedSnapshot')}>
                                                                <Value value={after[i]} />
                                                            </strong>
                                                        </div>
                                                    ) : (
                                                        <Value value={(after ?? before)![i]} />
                                                    )}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

function Value({ value }: { value: Result['rows'][number][number] }) {
    if (value === null) return <em>NULL</em>;
    const text =
        typeof value === 'string' && (value.trim() !== value || value === '' || value === 'NULL') ? JSON.stringify(value) : String(value);
    return <span title={text}>{text}</span>;
}
