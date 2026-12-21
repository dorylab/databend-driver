import { Button, Input, Dialog, EmptyState, Progress, Toolbar } from '@getdory/app-ui';
import { ArrowLeft, ArrowRight, ArrowUp, FolderOpen, ChevronRight, CloudUpload, FileText, RefreshCw } from 'lucide-react';
import { useState, useRef, useEffect } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import type { SourceFile, Format, Inspection, CsvFormat } from '../../shared/studio';
import { Grid, Pager, Pick, ProgressSteps, Status, useCall, useWrite, writeFailure } from './common';
import { useText } from './messages';
import { Import } from './Import';

export function formatOf(name: string): Format | undefined {
    if (/\.csv$/i.test(name)) return 'CSV';
    if (/\.(ndjson|jsonl)$/i.test(name)) return 'NDJSON';
    if (/\.parquet$/i.test(name)) return 'PARQUET';
}
type Step = 'chooseFile' | 'previewData' | 'configure' | 'review';
export function Stage() {
    const call = useCall(),
        t = useText(),
        write = useWrite();
    const stages = useQuery({ queryKey: ['stages'], queryFn: ({ signal }) => call<string[]>('sqlRead_stages', {}, signal) });
    const [stage, setStage] = useState('~');
    const [file, setFile] = useState<SourceFile>();
    const [step, setStep] = useState<Step>('chooseFile');
    const [pending, setPending] = useState(false);
    const workflow = useRef<HTMLElement>(null);
    useEffect(() => {
        workflow.current?.closest('main')?.scrollTo({ top: 0 });
    }, [step]);
    function choose(selected?: SourceFile) {
        setFile(selected);
        setStep(selected ? 'previewData' : 'chooseFile');
    }
    return (
        <section className="stack workflow" ref={workflow}>
            <ProgressSteps
                title={t('import')}
                current={step}
                steps={write ? ['chooseFile', 'previewData', 'configure', 'review'] : ['chooseFile', 'previewData']}
            />
            <div hidden={!!file}>
                <Files
                    key={stage}
                    stage={stage}
                    pending={pending}
                    setPending={setPending}
                    choose={choose}
                    selector={<Pick title={t('stage')} value={stage} change={setStage} items={stages.data ?? ['~']} disabled={pending} />}
                    status={<Status state={stages} />}
                />
            </div>
            {file && <Inspect file={file} step={step} setStep={setStep} reset={() => choose()} />}
        </section>
    );
}

function Files({
    stage,
    pending,
    setPending,
    choose,
    selector,
    status,
}: {
    stage: string;
    pending: boolean;
    setPending: (v: boolean) => void;
    choose: (file: SourceFile) => void;
    selector: React.ReactNode;
    status: React.ReactNode;
}) {
    const [offset, setOffset] = useState(0);
    const write = useWrite(),
        t = useText();
    const [folder, setFolder] = useState(''),
        [draft, edit] = useState('');
    const files = useFiles(stage, folder, offset);
    const [browsing, setBrowsing] = useState(false);
    function apply(path: string) {
        setFolder(path);
        edit(path);
        setOffset(0);
        setBrowsing(false);
    }
    return (
        <div className="stack">
            <div className="section-heading">
                <h2>{t('chooseFile')}</h2>
                <small>{t(write ? 'chooseHint' : 'sourceHint')}</small>
            </div>
            <div className="location">
                {selector}
                <label className="field">
                    {t('folder')}
                    <Input
                        placeholder="/"
                        value={draft}
                        disabled={pending}
                        onChange={(e) => edit(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                setBrowsing(true);
                            }
                        }}
                    />
                </label>
                <Button size="sm" type="button" onClick={() => setBrowsing(true)} variant="outline" disabled={pending}>
                    {t('filter')}
                </Button>
            </div>
            {browsing && (
                <StageBrowser
                    stage={stage}
                    initial={draft.trim().replace(/^\/+|\/+$/g, '')}
                    close={() => setBrowsing(false)}
                    apply={apply}
                    choose={choose}
                />
            )}
            {status}
            {write ? (
                <Upload
                    stage={stage}
                    setPending={setPending}
                    complete={(f) => {
                        choose(f);
                        void files.refetch();
                    }}
                />
            ) : (
                <small>{t('readonly')}</small>
            )}
            <div className="section-heading">
                <strong>{t('staged')}</strong>
                <code>
                    @{stage}/{folder}
                </code>
                <Status state={files} />
                <Button
                    size="sm"
                    className="push"
                    variant="ghost"
                    disabled={pending || files.isFetching}
                    onClick={() => void files.refetch()}
                >
                    <RefreshCw size={14} />
                    {t('refresh')}
                </Button>
            </div>
            <div className="list">
                {files.data?.slice(0, 100).map((f) => (
                    <button
                        key={f.path}
                        className="file"
                        disabled={pending || !formatOf(f.path)}
                        title={formatOf(f.path) ? f.path : t('unsupported')}
                        onClick={() => choose(f)}
                    >
                        <FileText size={17} />
                        <span>{f.path}</span>
                        <small>{f.size} B</small>
                        <small>{f.modified}</small>
                        <ChevronRight size={16} />
                    </button>
                ))}
            </div>
            {files.data && !files.data.length && <EmptyState />}
            <Pager offset={offset} set={setOffset} more={(files.data?.length ?? 0) > 100} />
        </div>
    );
}
function useFiles(stage: string, folder: string, offset: number) {
    const call = useCall();
    return useQuery({
        queryKey: ['files', stage, offset, folder],
        queryFn: ({ signal }) => call<SourceFile[]>('sqlRead_files', { stage, offset, folder: folder || undefined }, signal),
    });
}

function StageBrowser({
    stage,
    initial,
    close,
    apply,
    choose,
}: {
    stage: string;
    initial: string;
    close: () => void;
    apply: (path: string) => void;
    choose: (file: SourceFile) => void;
}) {
    const t = useText();
    const [folder, setFolder] = useState(initial);
    const [offset, setOffset] = useState(0);
    const files = useFiles(stage, folder, offset);
    const prefix = folder ? folder + '/' : '';
    const entries = (files.data ?? [])
        .slice(0, 100)
        .map((file) => ({ file, name: file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path }));
    const folders = [...new Set(entries.filter(({ name }) => name.includes('/')).map(({ name }) => name.split('/')[0]))];
    function navigate(path: string) {
        setFolder(path);
        setOffset(0);
    }
    return (
        <Dialog title={t('browseStage')} closeLabel={t('close')} onClose={close}>
            <div className="section-heading">
                <Button
                    size="sm"
                    variant="outline"
                    disabled={!folder}
                    aria-label={t('up')}
                    title={t('up')}
                    onClick={() => navigate(folder.split('/').slice(0, -1).join('/'))}
                >
                    <ArrowUp size={15} />
                </Button>
                <code>
                    @{stage}/{prefix}
                </code>
                <Status state={files} />
            </div>
            <div className="list" key={JSON.stringify([folder, offset])}>
                {folders.map((name) => (
                    <button key={name + '/'} className="file" onClick={() => navigate(prefix + name)}>
                        <FolderOpen size={17} />
                        <span>{name}/</span>
                        <ChevronRight size={16} />
                    </button>
                ))}
                {entries
                    .filter(({ name }) => !name.includes('/'))
                    .map(({ name, file }) => (
                        <button
                            key={file.path}
                            className="file"
                            disabled={!formatOf(name)}
                            title={formatOf(name) ? file.path : t('unsupported')}
                            onClick={() => {
                                apply(folder);
                                choose(file);
                            }}
                        >
                            <FileText size={17} />
                            <span>{name}</span>
                            <small>{file.size} B</small>
                            <ChevronRight size={16} />
                        </button>
                    ))}
            </div>
            {files.data && !files.data.length && <small>{t('noFiles')}</small>}
            <Pager offset={offset} set={setOffset} more={(files.data?.length ?? 0) > 100} />
            <div className="section-heading">
                <Button variant="outline" onClick={close}>
                    {t('cancel')}
                </Button>
                <Button className="push" variant="primary" disabled={!files.data || !!files.error} onClick={() => apply(folder)}>
                    {t('useFolder')}
                </Button>
            </div>
        </Dialog>
    );
}

function Upload({
    stage,
    complete,
    setPending,
}: {
    stage: string;
    complete: (file: SourceFile) => void;
    setPending: (v: boolean) => void;
}) {
    const call = useCall(),
        t = useText(),
        controller = useRef<AbortController | null>(null);
    const [cancelled, setCancelled] = useState(false);
    function stop() {
        setCancelled(true);
        controller.current?.abort();
    }
    const [picked, pick] = useState<File>(),
        [percent, progress] = useState(0);
    useEffect(() => () => controller.current?.abort(), []);
    const upload = useMutation({
        retry: false,
        mutationFn: async (file: File) => {
            const abort = new AbortController();
            controller.current = abort;
            const { signal } = abort;
            let id = '';
            try {
                const token = await call<{ id: string }>('sqlWrite_beginUpload', { stage, name: file.name, size: file.size }, signal);
                id = token.id;
                for (let offset = 0; offset < file.size; ) {
                    const chunk = new Uint8Array(await file.slice(offset, offset + 192 * 1024).arrayBuffer());
                    let binary = '';
                    for (let i = 0; i < chunk.length; i += 8192) binary += String.fromCharCode(...chunk.subarray(i, i + 8192));
                    const reply = await call<{ offset: number }>('sqlWrite_chunk', { id, offset, data: btoa(binary) }, signal);
                    if (reply.offset !== offset + chunk.length) throw Error('INVALID_REQUEST');
                    offset = reply.offset;
                    progress(Math.floor((99 * offset) / file.size));
                }
                const saved = await call<{ path: string }>('sqlWrite_finishUpload', { id }, signal);
                id = '';
                progress(100);
                const [f] = await call<SourceFile[]>('sqlRead_files', { stage, offset: 0, path: saved.path }, signal);
                if (!f) throw Error('CURSOR_EXPIRED');
                return f;
            } finally {
                if (id) await call('sqlWrite_cancelUpload', { id }).catch(() => {});
                controller.current = null;
            }
        },
        onSuccess: complete,
        onSettled: () => {
            setPending(false);
            pick(undefined);
        },
    });
    function select(f?: File) {
        if (!upload.isPending && f) {
            upload.reset();
            setCancelled(false);
            progress(0);
            pick(f);
        }
    }
    return (
        <section className="upload">
            <label
                className="drop"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                    e.preventDefault();
                    select(e.dataTransfer.files[0]);
                }}
            >
                <CloudUpload size={22} />
                <strong>{t('drop')}</strong>
                <small>CSV · Parquet · NDJSON</small>
                <input
                    type="file"
                    accept=".csv,.parquet,.ndjson,.jsonl"
                    disabled={upload.isPending}
                    onChange={(e) => {
                        select(e.target.files?.[0]);
                        e.target.value = '';
                    }}
                />
            </label>
            {picked && (
                <Dialog title={t('upload')} closeLabel={t('close')} onClose={() => (upload.isPending ? stop() : pick(undefined))}>
                    <div className="stack">
                        <code>
                            @{stage}/dory/…/{picked.name}
                        </code>
                        <p>{t('shared')}</p>
                        {!formatOf(picked.name) || !picked.size ? (
                            <p>{t('unsupported')}</p>
                        ) : upload.isPending ? (
                            <>
                                <Progress value={percent} max={100} />
                                <Button onClick={stop}>
                                    {t('cancel')} · {percent}%
                                </Button>
                            </>
                        ) : (
                            <Button
                                variant="primary"
                                onClick={() => {
                                    setPending(true);
                                    upload.mutate(picked);
                                }}
                            >
                                {t('upload')}
                            </Button>
                        )}
                    </div>
                </Dialog>
            )}
            {upload.isError && <strong role="alert">{t(cancelled ? 'cancelled' : writeFailure(upload.error).status)}</strong>}
            {upload.data && (
                <small>
                    {t('uploaded')} · {upload.data.path}
                </small>
            )}
        </section>
    );
}

function Inspect({ file, step, setStep, reset }: { file: SourceFile; step: Step; setStep: (v: Step) => void; reset: () => void }) {
    const [header, setHeader] = useState(true),
        t = useText(),
        call = useCall(),
        write = useWrite();
    const format = formatOf(file.path)!;
    const [preset, setPreset] = useState('');
    const formats = useQuery({
        queryKey: ['csvFormats'],
        enabled: format === 'CSV',
        queryFn: ({ signal }) => call<CsvFormat[]>('sqlRead_csvFormats', {}, signal),
    });
    const csvFormat = formats.data?.find((f) => f.name === preset);
    const input = { ...file, format, header: format === 'CSV' && !csvFormat && header, csvFormat };
    const sample = useQuery({ queryKey: ['inspect', input], queryFn: ({ signal }) => call<Inspection>('sqlRead_inspect', input, signal) });
    const preview = step === 'previewData';
    const [started, start] = useState(false);
    return (
        <>
            <div className="source-summary">
                <FileText size={18} />
                <code>
                    @{file.stage}/{file.path}
                </code>
                <small>
                    {format} · {file.size} B
                </small>
            </div>
            <div hidden={!preview}>
                <div className="stack">
                    <div className="section-heading">
                        <h2>{t('previewData')}</h2>
                        {sample.data && (
                            <small>
                                {t('sampleRows')} · {sample.data.sample.rows.length}
                            </small>
                        )}
                        <Status state={sample} />
                    </div>
                    {format === 'CSV' && (
                        <Toolbar>
                            {!!formats.data?.length && (
                                <Pick
                                    title={t('csvFormat')}
                                    value={preset || t('comma')}
                                    items={[t('comma'), ...formats.data.map((f) => f.name)]}
                                    change={(v) => setPreset(v === t('comma') ? '' : v)}
                                />
                            )}
                            {csvFormat ? (
                                <small>{t('useFormat')}</small>
                            ) : (
                                <label className="check">
                                    <Input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} />
                                    {t('header')}
                                </label>
                            )}
                        </Toolbar>
                    )}
                    {sample.data && <Grid result={sample.data.sample} />}
                    {sample.data?.manual && <small>{t('manual')}</small>}
                    <div className="step-actions">
                        <Button variant="outline" onClick={reset}>
                            <ArrowLeft size={15} />
                            {t('changeFile')}
                        </Button>
                        {write && (
                            <Button
                                variant="primary"
                                disabled={!sample.data || sample.isFetching || !!sample.error}
                                onClick={() => {
                                    start(true);
                                    setStep('configure');
                                }}
                            >
                                {t('configure')}
                                <ArrowRight size={15} />
                            </Button>
                        )}
                    </div>
                </div>
            </div>
            {started && write && sample.data && (
                <div hidden={preview}>
                    <Import
                        key={JSON.stringify(input)}
                        input={input}
                        initial={sample.data.fields}
                        reviewing={step === 'review'}
                        go={setStep}
                        reset={reset}
                    />
                </div>
            )}
        </>
    );
}
