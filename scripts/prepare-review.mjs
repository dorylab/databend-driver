// Prepare unsigned submission assets from three independently built packages.
// The current public indexes must already have been downloaded for verification.
import assert from 'node:assert/strict';
import { createHash, verify } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { catalogMediaSchema, catalogSchema } from '@getdory/app-protocol';

const [baseline, publicKeyFile, output, ...builds] = process.argv.slice(2);
assert.ok(
    baseline && publicKeyFile && output && builds.length === 3,
    'Usage: node scripts/prepare-review.mjs BASE_INDEX_DIR PUBLIC_KEY OUTPUT MAC_BUILD ARM_BUILD X64_BUILD',
);
const key = await readFile(publicKeyFile);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (object) => JSON.stringify(object, null, 2) + '\n';
async function verifiedIndex(name) {
    const raw = await readFile(join(baseline, name));
    const signature = await readFile(join(baseline, name + '.sig'), 'utf8');
    assert.ok(verify(null, raw, key, Buffer.from(signature.trim(), 'base64')), 'Invalid baseline signature for ' + name);
    return JSON.parse(raw);
}
const catalog = catalogSchema.parse(await verifiedIndex('catalog-v2.json'));
const media = catalogMediaSchema.parse(await verifiedIndex('catalog-media-v2.json'));
assert.equal(catalog.revision, media.revision);
assert.ok(!catalog.apps.some((app) => app.id === 'dory.databend-studio'), 'Databend is already in the baseline catalog');
const revision = catalog.revision + 1;
const baseUrl = 'https://github.com/dorylab/dory-apps/releases/download/catalog-' + revision + '/';
const screenshot = 'databend-studio-sql-console.png';
const gallery = await readFile(new URL('../docs/gallery/sql-console.png', import.meta.url));
const icon = await readFile(new URL('../assets/icon.png', import.meta.url));
const manifest = JSON.parse(await readFile(new URL('../dory.manifest.json', import.meta.url), 'utf8'));
const targets = new Set(['darwin-arm64', 'linux-x64', 'linux-arm64']);
const artifacts = new Map([[screenshot, gallery]]);
for (const build of builds) {
    const entries = catalogSchema.parse(JSON.parse(await readFile(join(build, 'catalog-entry.json'), 'utf8'))).apps;
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry.id, 'dory.databend-studio');
    assert.equal(entry.version, manifest.version);
    assert.equal(entry.minHostVersion, manifest.minHostVersion);
    assert.ok(targets.delete(entry.platform + '-' + entry.arch), 'Duplicate or unknown platform');
    const filename = basename(new URL(entry.url).pathname);
    assert.equal(filename, [entry.id, entry.version, entry.platform, entry.arch].join('-') + '.doryapp');
    const archive = await readFile(join(build, filename));
    assert.equal(archive.byteLength, entry.size);
    assert.equal(hash(archive), entry.sha256);
    artifacts.set(filename, archive);
    catalog.apps.push({
        ...entry,
        url: baseUrl + filename,
        screenshot: baseUrl + screenshot,
        description:
            'Explore Databend Cloud and self-hosted databases, preview tables and views, and execute SQL with Dory access controls.',
        changelog: 'Supports the Dory SSH tunnel and TLS settings for remote data sources.',
    });
    if (!media.apps.some((item) => item.id === entry.id && item.sha256 === entry.sha256)) {
        media.apps.push({ id: entry.id, sha256: entry.sha256, icon: icon.toString('base64'), screenshots: [baseUrl + screenshot] });
    }
}
artifacts.set('catalog-v3.json', Buffer.from(json(catalogSchema.parse({ ...catalog, revision }))));
artifacts.set('catalog-media-v3.json', Buffer.from(json(catalogMediaSchema.parse({ ...media, revision }))));
await mkdir(output, { recursive: true });
for (const [filename, bytes] of artifacts) await writeFile(join(output, filename), bytes);
await writeFile(join(output, 'SHA256SUMS'), [...artifacts.entries()].map(([name, bytes]) => hash(bytes) + '  ' + name).join('\n') + '\n');
const submission = await readFile(new URL('../docs/submission.md', import.meta.url), 'utf8');
await writeFile(join(output, 'submission.md'), submission.replace('(gallery/sql-console.png)', '(' + screenshot + ')'));
console.log('Prepared catalog revision ' + revision + ' in ' + output);
