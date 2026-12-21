import type { AppDriver, DriverNetwork, Features, RemoteConfig } from '@getdory/app-protocol';
import * as engine from './engine/index';
import { methods, workbench } from './studio';
import { fixture } from './preview';

const features: Features = {
    capabilities: ['catalog.databases', 'catalog.list', 'schema.read', 'data.scan', 'sql.execute', 'sql.write'],
    methods,
};
type Driver = AppDriver<RemoteConfig>;
export const hello: Driver['hello'] = () => ({ protocolVersion: 1, ...features });
function source(config: RemoteConfig, network?: DriverNetwork) {
    if (config.preview) return { config: { remote: { endpoint: 'https://preview.invalid', username: 'preview' } }, network: fixture };
    if (!network) throw Error('DRIVER_INCOMPATIBLE');
    return { config, network };
}
export const test: Driver['test'] = (options, signal, transport) => {
    const { config, network } = source(options, transport);
    return engine.test(config, signal, network);
};
export const open: Driver['open'] = async (options, signal, transport) => {
    const { config, network } = source(options, transport);
    const { listDatabases, listTables, describeTable, scan, executeSql, close } = await engine.open(config, signal, network);
    const studio = workbench(config, network);
    return {
        capabilities: () => features,
        listDatabases,
        listTables,
        describeTable,
        scan,
        executeSql,
        invoke: studio.invoke,
        async close() {
            studio.close();
            await close();
        },
    };
};
