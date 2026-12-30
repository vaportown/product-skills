import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { originalIcon } from './fixtures/listing-icon.mjs';
import { MAX_ICON_BYTES, agentInstallInstructions, fetchListingIcon, listingIconBytes, listingIconPath, listingInterface, portfolioIconURL, validateListingPNG } from '../scripts/listing.mjs';

const project = { id: 'yaptake', name: 'Yaptake', short: 'Edit video by transcript on your Mac.', icon: '/products/yaptake/icon.png' };
const response = (body = originalIcon(), extras = {}) => new Response(body, { headers: { 'content-type': 'image/png', etag: '"one"', ...extras } });
const snapshot = async () => fetchListingIcon(project, { fetchImpl: async () => response() });

test('a public listing icon must be a complete square PNG with bounded, verified chunks and pixel data', () => {
  const bytes = originalIcon(); assert.deepEqual(validateListingPNG(bytes), { width: 512, height: 512 });
  for (const invalid of [Buffer.from('not a PNG'), bytes.subarray(0, bytes.length - 1), Buffer.concat([bytes, Buffer.from('extra')]), originalIcon({ size: 511 }), Buffer.alloc(MAX_ICON_BYTES + 1)]) assert.throws(() => validateListingPNG(invalid));
  const damaged = Buffer.from(bytes); damaged[32] ^= 1; assert.throws(() => validateListingPNG(damaged), /identity/);
  const unicodeType = Buffer.from(bytes); unicodeType[12] |= 128; assert.throws(() => validateListingPNG(unicodeType), /identity/);
});
test('only the portfolio public origin can supply a listing icon, without auth, redirects or an unbounded response', async () => {
  const seen = []; const first = await fetchListingIcon(project, { fetchImpl: async (url, options) => { seen.push({ url, options }); return response(); } });
  assert.equal(seen[0].url, 'https://hraness.com/products/yaptake/icon.png'); assert.equal(seen[0].options.method, 'GET'); assert.equal(seen[0].options.redirect, 'error');
  assert(!seen[0].options.headers.authorization); assert(!seen[0].options.headers.cookie); assert.equal(seen[0].options.headers.accept, 'image/png');
  for (const changed of [{ ...project, icon: 'https://other.test/icon.png' }, { ...project, icon: '/products/yaptake/../private.png' }, { ...project, id: 'other' }, { ...project, id: 'sponge', icon: '/products/sponge/icon.png' }]) await assert.rejects(fetchListingIcon(changed, { fetchImpl: async () => { throw new Error('Unexpected request'); } }));
  for (const bad of [() => new Response('', { status: 404 }), () => new Response(originalIcon(), { headers: { 'content-type': 'text/html' } }), () => response(Buffer.alloc(MAX_ICON_BYTES + 1)), () => { const value = response(); Object.defineProperty(value, 'redirected', { value: true }); return value; }]) await assert.rejects(fetchListingIcon(project, { fetchImpl: async () => bad() }));
  assert(listingIconBytes(first, 'yaptake').equals(originalIcon()));
});
test('admitted icon bytes and conditional transport retain exact identity without same-byte churn', async () => {
  const first = await snapshot(); assert.equal(first.sha256, createHash('sha256').update(originalIcon()).digest('hex'));
  const same = await fetchListingIcon(project, { previous: first, fetchImpl: async () => response(originalIcon(), { etag: '"different"' }) }); assert.deepEqual(same, first);
  const unchanged = await fetchListingIcon(project, { previous: first, fetchImpl: async (_url, options) => { assert.equal(options.headers['if-none-match'], '"one"'); return new Response(null, { status: 304 }); } }); assert.deepEqual(unchanged, first);
  await assert.rejects(fetchListingIcon(project, { fetchImpl: async () => new Response(null, { status: 304 }) }));
  const changed = await fetchListingIcon(project, { previous: first, fetchImpl: async () => response(originalIcon({ marker: 44 })) }); assert.notEqual(changed.sha256, first.sha256);
  for (const change of [{ url: 'https://another.test/icon.png' }, { bytes: first.bytes + 1 }, { sha256: '0'.repeat(64) }, { base64: first.base64 + '===' }, { etag: 'bad\nheader' }, { private: true }]) assert.throws(() => listingIconBytes({ ...first, ...change }, 'yaptake'));
});
test('listing asset paths are closed and runtime requirements describe actual separate prerequisites', () => {
  for (const id of ['yaptake', 'textmock']) { assert(listingIconPath(`plugins/${id}/assets/icon.png`)); assert.equal(portfolioIconURL({ id, icon: `/products/${id}/icon.png` }), `https://hraness.com/products/${id}/icon.png`); }
  for (const path of ['plugins/vaporcut', 'directory/claude/vaporcut', 'directory/claude/yaptake', 'mcpb/vaporcut', 'mcpb/yaptake']) assert(listingIconPath(`${path}/assets/icon.png`), path);
  for (const path of ['plugins/yaptake/assets/private.png', 'plugins/yaptake/assets/../icon.png', 'skills/yaptake/assets/icon.png', 'skills/vaporcut/assets/icon.png', 'mcpb/textmock/assets/icon.png', 'plugins/yapwing/assets/icon.png', 'plugins/sponge/assets/icon.png', 'mcpb/sponge/assets/icon.png', 'plugins/oh/assets/icon.png', 'directory/claude/oh/assets/icon.png', 'plugins/other/assets/icon.png']) assert.equal(listingIconPath(path), false);
  const make = (runtime) => listingInterface({ product: { name: 'A product', description: 'An original product description.', url: 'https://example.test' }, runtime }, { short: 'An original subtitle.' }, true);
  const app = make({ install: { type: 'app' }, platform: { minimumVersion: '26.0' } }); assert(app.longDescription.includes('Apple silicon')); assert.equal(app.logo, './assets/icon.png'); assert.equal(app.composerIcon, app.logo); assert.deepEqual(app.capabilities, []);
  assert(make({ install: { type: 'private-release' }, bun: '>=1.3.14' }).longDescription.includes('Requires access'));
  assert(make({ install: { type: 'web' }, helper: { node: '>=24.0.0' } }).longDescription.includes('share-link helper'));
});
test('each generated install section names its actual product and marketplace without claiming a store listing', () => {
  for (const id of ['yaptake', 'textmock']) {
    const text = agentInstallInstructions(id); assert(text.includes(`codex plugin add ${id}@hraness-products`)); assert(text.includes(`/plugin install ${id} --marketplace hraness/product-skills`)); assert(text.includes('team marketplace administrator')); assert(!text.includes('<owner>')); assert(text.includes('separate from public directory approval'));
  }
  for (const id of ['unknown', 'sponge', 'dawn', 'oh']) assert.throws(() => agentInstallInstructions(id));
});
test('install instructions explain a rename only under the current package name', () => {
  for (const name of ['yaptake', 'textmock']) assert(!agentInstallInstructions(name).includes('## Move from'), name);
  const text = agentInstallInstructions('vaporcut'); assert.equal(text.match(/^## Move from `yaptake`$/gm).length, 1);
  assert(text.includes('/plugin install vaporcut --marketplace hraness/product-skills')); assert(!text.includes('/plugin install yaptake'));
  for (const [remove, add] of [['codex plugin marketplace upgrade hraness-products', 'codex plugin remove yaptake@hraness-products'], ['codex plugin remove yaptake@hraness-products', 'codex plugin add vaporcut@hraness-products\n```\n\nIf'], ['npx skills remove yaptake', 'npx skills add hraness/product-skills --skill vaporcut']]) assert(text.indexOf(remove) !== -1 && text.indexOf(remove) < text.indexOf(add), remove);
});

const { readFile, mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
const { join } = await import('node:path');
const { tmpdir } = await import('node:os');
const { reconcile, render, packages, renderedPackageFingerprint, writeRendered, checkRendered } = await import('../scripts/distribution.mjs');
const { captureGenerated } = await import('../scripts/refresh.mjs');
const portfolio = JSON.parse(await readFile(new URL('../catalog/portfolio.json', import.meta.url), 'utf8'));
const license = await readFile(new URL('../LICENSE', import.meta.url), 'utf8');
const empty = () => ({ schemaVersion: 1, products: {} });
const helper = '// Synthetic encoder fixture.\nexport const version = "1.2.3";\n';
function syntheticBundle() {
  return { schemaVersion: 1, manifest: { schemaVersion: 1, license: 'MIT', product: { id: 'textmock', name: 'Textmock', url: 'https://textmock.com', description: 'An original synthetic conversation fixture.', agentGuideUrl: 'https://textmock.com/docs/agents' }, runtime: { command: 'textmock-link', version: '1.2.3', versionScope: 'helper', install: { type: 'web', url: 'https://textmock.com' }, helper: { path: 'scripts/textmock-link.mjs', node: '>=24.0.0' } } }, files: { LICENSE: license, 'scripts/textmock-link.mjs': helper, 'README.md': '# Original fixture\n\nThis synthetic fixture demonstrates a complete selected public integration. Open the product editor and check the conversation before exporting media. Use https://textmock.com for product information and https://textmock.com/docs/agents for setup. No private source, account or real conversation is part of this original test fixture.\n', 'skills/textmock/SKILL.md': '---\nname: textmock\ndescription: Use an original synthetic conversation fixture.\n---\n\nRead https://textmock.com/docs/agents before choosing a local task.\n' } };
}
function sources({ cached = false, icon = () => response(), bundle = syntheticBundle() } = {}) {
  return async (url) => {
    if (url === 'https://hraness.com/products/textmock/icon.png') return icon();
    if (url.endsWith('/integrations/textmock.json')) return cached ? new Response(null, { status: 304 }) : new Response(JSON.stringify(bundle));
    if (url.endsWith('/docs/agents')) return new Response('Textmock setup guide');
    if (url.endsWith('/integrations/textmock-link.mjs')) return new Response(helper);
    throw new Error('Unexpected original fixture request');
  };
}
test('a changed public icon advances only its package once, including legacy and cached-source migration', async () => {
  const initial = await reconcile({ state: empty(), bundles: {}, portfolio, selected: ['textmock'], fetchImpl: sources() });
  assert.equal(initial.outcomes[0].status, 'updated');
  const legacy = structuredClone(initial.state); delete legacy.products.textmock.listingIcon;
  legacy.products.textmock.packageFingerprint = renderedPackageFingerprint('textmock', legacy.products.textmock, initial.bundles.textmock, portfolio);
  assert.throws(() => packages(legacy, render(legacy, initial.bundles, portfolio)), /listing icons/);
  const migrated = await reconcile({ state: legacy, bundles: initial.bundles, portfolio, selected: ['textmock'], fetchImpl: sources({ cached: true }) });
  assert.equal(migrated.state.products.textmock.revision, legacy.products.textmock.revision + 1); assert(migrated.state.products.textmock.listingIcon);
  const changed = await reconcile({ state: migrated.state, bundles: migrated.bundles, portfolio, selected: ['textmock'], fetchImpl: sources({ cached: true, icon: () => response(originalIcon({ marker: 99 })) }) });
  assert.equal(changed.state.products.textmock.revision, migrated.state.products.textmock.revision + 1); assert.equal(changed.state.products.textmock.contentHash, migrated.state.products.textmock.contentHash); assert.equal(changed.state.products.textmock.runtimeVersion, '1.2.3');
  const again = await reconcile({ state: changed.state, bundles: changed.bundles, portfolio, selected: ['textmock'], fetchImpl: sources({ cached: true, icon: () => new Response(null, { status: 304 }) }) });
  assert.deepEqual(again.state, changed.state); assert.equal(again.changed, false);
});
test('failed icon reads preserve the complete prior source and package even when new source text qualifies', async () => {
  const initial = await reconcile({ state: empty(), bundles: {}, portfolio, selected: ['textmock'], fetchImpl: sources() });
  const bundle = syntheticBundle(); bundle.files['README.md'] += '\nA new original source paragraph.\n';
  for (const icon of [() => new Response('', { status: 404 }), () => response(Buffer.from('not a PNG')), () => { throw new Error('Public source is unavailable'); }]) {
    const stopped = await reconcile({ state: initial.state, bundles: initial.bundles, portfolio, selected: ['textmock'], fetchImpl: sources({ bundle, icon }) });
    assert.equal(stopped.outcomes[0].status, 'pending'); assert.deepEqual(stopped.state, initial.state); assert.deepEqual(stopped.bundles, initial.bundles);
  }
});
test('binary generation and refresh allow only a validated icon and compare exact bytes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'listing-binary-')); t.after(() => rm(root, { recursive: true, force: true }));
  const path = 'plugins/yaptake/assets/icon.png', bytes = originalIcon(); const output = { [path]: bytes };
  await writeRendered(root, output); await checkRendered(root, output);
  assert((await captureGenerated(root, 'products', [path]))[path].equals(bytes));
  await writeFile(join(root, path), originalIcon({ marker: 91 })); await assert.rejects(checkRendered(root, output), /stale/);
  await assert.rejects(writeRendered(root, { [path]: Buffer.from('not a PNG') }));
  await assert.rejects(writeRendered(root, { 'plugins/yaptake/private.bin': bytes }), /binary/);
});
