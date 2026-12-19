import { pack } from './node_modules/@getdory/app-kit/release.mjs';
import manifest from './dory.manifest.json' with { type: 'json' };
const local = {
    ...manifest,
    id: manifest.id.replace(/^dory[.]/, 'local.'),
    publisher: 'local',
    driver: { ...manifest.driver, id: 'local-' + manifest.driver.id },
};
await pack({ root: import.meta.dirname, manifest: local, output: 'dist/local' });
