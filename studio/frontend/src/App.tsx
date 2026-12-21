import { AppPage, Button, ErrorState, Toolbar, useDoryContext } from '@getdory/app-ui';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Database, History, FolderOpen, SquareTerminal, CloudUpload, ChevronDown } from 'lucide-react';
import type { ConnectionInfo } from '../../shared/studio';
import { useCall, useOpen, Status } from './common';
import { useText } from './messages';
import { TimeTravel } from './TimeTravel';
import { Stage } from './Stage';

export default function App() {
    const t = useText(),
        ctx = useDoryContext(),
        open = useOpen(),
        call = useCall();
    const info = useQuery({
        queryKey: ['info'],
        enabled: false,
        queryFn: ({ signal }) => call<ConnectionInfo>('sqlRead_info', {}, signal),
    });
    const read = ctx.methods.includes('sqlRead_info');
    if (ctx.viewId === 'stage' || ctx.viewId === 'time-travel') {
        const stage = ctx.viewId === 'stage';
        return (
            <AppPage
                title={stage ? t('stage') : t('time')}
                actions={
                    <Button variant="ghost" onClick={() => open.go('overview')}>
                        {t('overview')}
                    </Button>
                }
            >
                {!!open.error && <ErrorState error={open.error} />}
                {!read ? <p>{t('denied')}</p> : stage ? <Stage /> : <TimeTravel />}
            </AppPage>
        );
    }
    const actions = [
        { key: 'stage', icon: CloudUpload, title: t('stage'), hint: t('stageHint'), show: read },
        { key: 'time-travel', icon: History, title: t('time'), hint: t('timeHint'), show: read },
        {
            key: 'dory.explorer',
            icon: FolderOpen,
            title: t('explorer'),
            hint: t('browseHint'),
            show: ctx.availableBuiltinViews?.includes('dory.explorer'),
        },
        {
            key: 'dory.sql-console',
            icon: SquareTerminal,
            title: t('console'),
            hint: t('queryHint'),
            show: ctx.availableBuiltinViews?.includes('dory.sql-console'),
        },
    ];
    return (
        <AppPage title={t('overview')}>
            <div className="home">
                <div className="identity">
                    <Database size={24} />
                    <div>
                        {ctx.connectionName !== 'Databend Studio' && <small>Databend Studio</small>}
                        <h2>{ctx.connectionName}</h2>
                    </div>
                </div>
                <div className="actions">
                    {actions
                        .filter((a) => a.show)
                        .map((a) => (
                            <button
                                type="button"
                                key={a.key}
                                className="tile"
                                onClick={() =>
                                    open.go(a.key, info.data && a.key.startsWith('dory.') ? { database: info.data.database } : undefined)
                                }
                            >
                                <a.icon size={22} />
                                <ArrowUpRight size={16} />
                                <strong>{a.title}</strong>
                                <span>{a.hint}</span>
                            </button>
                        ))}
                </div>
                {!!open.error && <ErrorState error={open.error} />}
                {!read ? (
                    <p>{t('denied')}</p>
                ) : (
                    <>
                        <Toolbar>
                            <Button variant="ghost" disabled={info.isFetching} onClick={() => void info.refetch()}>
                                {t('details')}
                                <ChevronDown size={14} />
                            </Button>
                            <Status state={info} />
                        </Toolbar>
                        {info.data && (
                            <dl>
                                {(['database', 'role', 'warehouse', 'version'] as const).map((k) => (
                                    <div key={k}>
                                        <dt>{t(k)}</dt>
                                        <dd>{info.data?.[k] || '—'}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </>
                )}
            </div>
        </AppPage>
    );
}
