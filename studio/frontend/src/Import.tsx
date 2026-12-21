import { Button, Input, Select, useDory } from '@getdory/app-ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Plus } from 'lucide-react';
import { useState } from 'react';
import type { Field, FileOptions, Mapping, Receipt, Destination } from '../../shared/studio';
import { Pick, ReceiptView, Status, useCall, useDatabases, useTables, writeFailure } from './common';
import { useText } from './messages';

type Navigation = { reviewing: boolean; go: (step: 'previewData' | 'configure' | 'review') => void; reset: () => void };
export function Import({ input, initial, ...nav }: { input: FileOptions; initial: Field[] } & Navigation) {
    const t = useText(),
        dbs = useDatabases();
    const [db, setDb] = useState(''),
        [existing, setExisting] = useState(''),
        [append, setAppend] = useState(false);
    const database = db || dbs.data?.[0] || '';
    const tables = useTables(database, append);
    const [created, setCreated] = useState('');
    const [saved, save] = useState<Mapping[]>();
    const [name, setName] = useState(
        input.path
            .split('/')
            .pop()!
            .replace(/\.[^.]+$/, ''),
    );
    const table = created || existing;
    const dory = useDory();
    const dest = { database, table };
    const columns = useQuery({
        queryKey: ['columns', dest],
        enabled: append && !!table,
        queryFn: ({ signal }) => dory.catalog.describeTable(dest, { signal }),
    });
    const ready = database && (!append || columns.data);
    return (
        <section className="stack">
            {!nav.reviewing && (
                <>
                    <div className="section-heading">
                        <h2>{t('configure')}</h2>
                        <Status state={dbs} />
                        <Status state={tables} />
                        <Status state={columns} />
                    </div>
                    {created ? (
                        <strong>
                            {t('created')} · {database}.{created}
                        </strong>
                    ) : (
                        <div className="target-fields">
                            <div className="field">
                                <span>{t('mode')}</span>
                                <div role="group" aria-label={t('mode')} className="mode">
                                    <Button
                                        size="sm"
                                        aria-pressed={!append}
                                        variant={append ? 'outline' : 'primary'}
                                        onClick={() => setAppend(false)}
                                    >
                                        {t('newTable')}
                                    </Button>
                                    <Button
                                        size="sm"
                                        aria-pressed={append}
                                        variant={append ? 'primary' : 'outline'}
                                        onClick={() => setAppend(true)}
                                    >
                                        {t('append')}
                                    </Button>
                                </div>
                            </div>
                            <Pick
                                title={t('database')}
                                items={dbs.data ?? []}
                                value={database}
                                change={(v) => {
                                    setDb(v);
                                    setExisting('');
                                }}
                            />
                            {append ? (
                                <Pick title={t('table')} items={tables.data ?? []} value={existing} change={setExisting} />
                            ) : (
                                <label className="field">
                                    {t('name')}
                                    <Input value={name} onChange={(e) => setName(e.target.value)} />
                                </label>
                            )}
                        </div>
                    )}
                </>
            )}
            {ready ? (
                <Editor
                    key={JSON.stringify([dest, append])}
                    {...nav}
                    dest={{ database, table: append ? table : name }}
                    input={input}
                    initial={initial}
                    targets={append ? columns.data?.map((c) => ({ ...c, nullable: !!c.nullable })) : undefined}
                    saved={saved}
                    onCreated={(v, mapping) => {
                        save(mapping);
                        setCreated(v);
                        setAppend(true);
                    }}
                />
            ) : (
                <div className="step-actions">
                    <Button variant="outline" onClick={() => nav.go('previewData')}>
                        <ArrowLeft size={15} />
                        {t('back')}
                    </Button>
                    <Button disabled>
                        {t('review')}
                        <ArrowRight size={15} />
                    </Button>
                </div>
            )}
        </section>
    );
}

function Editor({
    dest,
    input,
    initial,
    targets,
    saved,
    onCreated,
    reviewing,
    go,
    reset,
}: Navigation & {
    dest: Destination;
    input: FileOptions;
    initial: Field[];
    targets?: Field[];
    saved?: Mapping[];
    onCreated: (v: string, mapping: Mapping[]) => void;
}) {
    const t = useText(),
        call = useCall(),
        dory = useDory(),
        cache = useQueryClient();
    const { table } = dest;
    const [fields, setFields] = useState<Mapping[]>(
        () =>
            saved ??
            initial.map((field, i) => {
                const match =
                    targets?.find((target) => target.name === field.name) ??
                    (input.format === 'CSV' && !input.header ? targets?.[i] : undefined);
                return {
                    ...field,
                    source: input.format === 'CSV' ? String(i + 1) : field.name,
                    name: targets ? (match?.name ?? '') : field.name,
                };
            }),
    );
    const target = { database: dest.database, table };
    const [created, setCreated] = useState(false);
    const [step, setStep] = useState<'create' | 'copy'>(targets ? 'copy' : 'create');
    const run = useMutation({
        retry: false,
        mutationFn: async (): Promise<Receipt> => {
            const selected = fields.filter((f) => f.name);
            if (!targets) {
                const result = await call<Receipt>('sqlWrite_create', {
                    ...target,
                    input,
                    fields: selected.map(({ name, type, nullable }) => ({ name, type, nullable })),
                }).catch(writeFailure);
                if (result.status !== 'done') return result;
                setCreated(true);
                setStep('copy');
                void cache.invalidateQueries({ queryKey: ['tables', dest.database] });
            }
            const actual = await dory.catalog.describeTable(target);
            const mapping: Mapping[] = [];
            for (const f of selected) {
                const col = actual.find((c) => c.name === f.name);
                const previous = targets?.find((c) => c.name === f.name);
                if (!col || (previous && (previous.type !== col.type || previous.nullable !== col.nullable))) throw Error('CURSOR_EXPIRED');
                mapping.push({ source: f.source, name: f.name, type: col.type, nullable: !!col.nullable });
            }
            return await call<Receipt>('sqlWrite_copy', { ...target, input, fields: mapping }).catch(writeFailure);
        },
    });
    const names = fields.map((f) => f.name).filter(Boolean);
    const valid =
        !!table.trim() &&
        names.length > 0 &&
        new Set(names).size === names.length &&
        fields.every((f) => !!f.source.trim() && (targets || (!!f.name.trim() && !!f.type.trim()))) &&
        !targets?.some((f) => !f.nullable && !names.includes(f.name));
    function update(index: number, change: Partial<Mapping>) {
        setFields((list) => list.map((item, i) => (i === index ? { ...item, ...change } : item)));
    }
    const receipt = run.data ?? (run.isError ? writeFailure(run.error) : null);
    if (reviewing) {
        const selected = fields.filter((f) => f.name);
        return (
            <>
                <div className="section-heading">
                    <h2>{t('review')}</h2>
                </div>
                <dl className="review-summary">
                    <div>
                        <dt>{t('destination')}</dt>
                        <dd>
                            {dest.database}.{table}
                        </dd>
                    </div>
                    <div>
                        <dt>{t('mode')}</dt>
                        <dd>{t(targets ? 'append' : 'newTable')}</dd>
                    </div>
                    {input.format === 'CSV' && (
                        <div>
                            <dt>{t('csvFormat')}</dt>
                            <dd>{input.csvFormat?.name ?? t(input.header ? 'header' : 'noHeader')}</dd>
                        </div>
                    )}
                </dl>
                {receipt ? (
                    <>
                        {created && (
                            <small>
                                {t('created')} · {table}
                            </small>
                        )}
                        <ReceiptView receipt={receipt} destination={target} inputPath={step === 'copy' ? input.path : undefined} />
                        <div className="step-actions">
                            {receipt.status === 'failed' && (
                                <Button
                                    variant="outline"
                                    onClick={() => {
                                        if (created) onCreated(table, fields);
                                        else run.reset();
                                        go('configure');
                                    }}
                                >
                                    <ArrowLeft size={15} />
                                    {t(created ? 'append' : 'configure')}
                                </Button>
                            )}
                            <Button className="push" variant="outline" onClick={reset}>
                                {t('again')}
                            </Button>
                        </div>
                    </>
                ) : (
                    <>
                        <div className="mapping">
                            <table>
                                <thead>
                                    <tr>
                                        <th>{t('source')}</th>
                                        <th>{t('target')}</th>
                                        <th>{t('type')}</th>
                                        <th>{t('nullable')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {selected.map((f) => {
                                        const chosen = targets?.find((c) => c.name === f.name) ?? f;
                                        return (
                                            <tr key={f.name}>
                                                <td>
                                                    <code>
                                                        {input.format === 'CSV' ? '$' : ''}
                                                        {f.source}
                                                    </code>
                                                </td>
                                                <td>{f.name}</td>
                                                <td>{chosen.type}</td>
                                                <td>{t(chosen.nullable ? 'yes' : 'no')}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <small>{t('policy')}</small>
                        <div className="step-actions">
                            <Button variant="outline" disabled={run.isPending} onClick={() => go('configure')}>
                                <ArrowLeft size={15} />
                                {t('back')}
                            </Button>
                            <Button disabled={!valid || run.isPending} onClick={() => run.mutate()}>
                                {run.isPending ? t(step === 'create' ? 'newTable' : 'import') + '…' : t('import')}
                            </Button>
                        </div>
                    </>
                )}
            </>
        );
    }
    return (
        <>
            <div className="section-heading">
                <strong>{t('columns')}</strong>
                <Button
                    size="sm"
                    className="push"
                    variant="outline"
                    disabled={fields.length >= 256}
                    onClick={() =>
                        setFields([
                            ...fields,
                            { source: input.format === 'CSV' ? String(fields.length + 1) : '', name: '', type: 'VARCHAR', nullable: true },
                        ])
                    }
                >
                    <Plus size={14} />
                    {t('add')}
                </Button>
            </div>
            {input.format === 'NDJSON' && <small>{t('jsonHint')}</small>}
            <div className="mapping">
                <table>
                    <thead>
                        <tr>
                            <th>{t('source')}</th>
                            <th>{t('target')}</th>
                            <th>{t('type')}</th>
                            <th>{t('nullable')}</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {fields.map((f, i) => {
                            const chosen = targets?.find((c) => c.name === f.name);
                            return (
                                <tr key={i}>
                                    <td>
                                        {i >= initial.length ? (
                                            <Input
                                                aria-label={t('source')}
                                                value={f.source}
                                                onChange={(e) => update(i, { source: e.target.value })}
                                            />
                                        ) : (
                                            <code>{input.format === 'CSV' ? '$' + f.source + ' · ' + initial[i]?.name : f.source}</code>
                                        )}
                                    </td>
                                    <td>
                                        {targets ? (
                                            <Select aria-label={t('target')} value={f.name} onValueChange={(name) => update(i, { name })}>
                                                <option value="">{t('skip')}</option>
                                                {targets.map((t) => (
                                                    <option key={t.name} value={t.name}>
                                                        {t.name}
                                                    </option>
                                                ))}
                                            </Select>
                                        ) : (
                                            <Input
                                                aria-label={t('target')}
                                                value={f.name}
                                                onChange={(e) => update(i, { name: e.target.value })}
                                            />
                                        )}
                                    </td>
                                    <td>
                                        {targets ? (
                                            chosen?.type
                                        ) : (
                                            <Input
                                                aria-label={t('type')}
                                                value={f.type}
                                                onChange={(e) => update(i, { type: e.target.value })}
                                            />
                                        )}
                                    </td>
                                    <td>
                                        <Input
                                            type="checkbox"
                                            aria-label={t('nullable')}
                                            disabled={!!targets}
                                            checked={targets ? !!chosen?.nullable : f.nullable}
                                            onChange={(e) => update(i, { nullable: e.target.checked })}
                                        />
                                    </td>
                                    <td>
                                        {i >= initial.length && (
                                            <Button onClick={() => setFields(fields.filter((_, index) => i !== index))}>
                                                {t('remove')}
                                            </Button>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {!valid && <small>{t('check')}</small>}
            <div className="step-actions">
                <Button variant="outline" onClick={() => go('previewData')}>
                    <ArrowLeft size={15} />
                    {t('back')}
                </Button>
                <Button disabled={!valid} onClick={() => go('review')}>
                    {t('review')}
                    <ArrowRight size={15} />
                </Button>
            </div>
        </>
    );
}
