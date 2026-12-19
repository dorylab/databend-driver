// App Kit isolates driver/ from the parent project. Stage the same sources with
// the driver-only protocol types while the adapter targets Studio's host SDK.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
await mkdir('driver/src/engine', { recursive: true });
for (const file of ['index.ts', 'http.ts']) {
    const source = await readFile('../driver/src/' + file, 'utf8');
    await writeFile('driver/src/engine/' + file, source.replace("from '@getdory/app-protocol'", "from '@getdory/driver-protocol'"));
}
