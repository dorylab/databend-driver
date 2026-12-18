// This identity is the update chain of the original local preview.
import { pack } from '../node_modules/@getdory/app-kit/release.mjs';
import { readProject } from '../node_modules/@getdory/app-kit/src/project.mjs';
const root = process.cwd();
const { manifest } = await readProject(root);
manifest.id = 'local.databend-studio';
manifest.publisher = 'local';
manifest.name = 'Databend (Local)';
manifest.driver.id = 'local-databend';
await pack({ root, manifest, target: 'desktop', output: 'dist/local-unified' });
