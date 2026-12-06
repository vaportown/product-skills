import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRODUCTS, appendPublications, canonicalUrl, checkLedgerAppendOnly, checkPackageFingerprints, checkRendered, clawhubPublicationId, clawhubPublicationUrl, digest, download, packages, parseUnique, productOrigins, reconcile as reconcileSources, recordGithub, render, renderedPackageFingerprint, validateBundle, validateLedger, validatePortfolio, verifyApp, writeRendered, zip } from '../scripts/distribution.mjs';
import { withOriginalIcon } from './fixtures/listing-icon.mjs';
const reconcile = (options) => reconcileSources({ ...options, fetchImpl: withOriginalIcon(options.fetchImpl ?? fetch) });


const license = await readFile(new URL('../LICENSE', import.meta.url), 'utf8');
// The three products' facts. The committed catalog may also list profile-only entries.
const catalogPortfolio = JSON.parse(await readFile(new URL('../catalog/portfolio.json', import.meta.url), 'utf8'));
const portfolio = { ...catalogPortfolio, projects: catalogPortfolio.projects.filter((p) => Object.hasOwn(PRODUCTS, p.id)) };
const withYiii = (facts) => ({ ...facts, projects: [...structuredClone(facts.projects), { id: 'yiii', name: 'yiii', url: 'https://yiii.io', short: 'Learn languages faster (ZH + EN).', icon: '/products/yiii/icon.png' }] });
const empty = () => ({ schemaVersion: 1, products: {} });
const json = (value, options) => new Response(JSON.stringify(value), options);
function bundle(id = 'yaptake', revision = 1) {
  const p = portfolio.projects.find((p) => p.id === id);
  const runtime = id === 'textmock' ? { command: 'textmock-link', version: '1.0.0', versionScope: 'helper', install: { type: 'web', url: 'https://textmock.com' }, helper: { path: 'scripts/textmock-link.mjs', node: '>=24.0.0' } } : { command: id === 'oh' ? 'oh-router' : id, version: '0.1.0', build: '8', install: { type: 'app', url: p.url }, platform: { os: 'macos', architecture: 'arm64', minimumVersion: id === 'oh' ? '15.0' : '26.0' } };
  const extras = id === 'textmock' ? { 'scripts/textmock-link.mjs': '// A synthetic encoder fixture, not the product implementation.\nexport const version = \"1.0.0\";\n' } : {};
  return { schemaVersion: 1, manifest: { schemaVersion: 1, product: { id, name: p.name, url: p.url, description: p.short, agentGuideUrl: `${p.url}/docs/agents` }, runtime, ...(id === 'yaptake' ? { mcp: { command: id, args: ['mcp'] } } : {}), license: 'MIT' }, files: { ...extras, [`skills/${id}/SKILL.md`]: `---\nname: ${id}\ndescription: Use ${p.name} for a local product task.\n---\n\nRead the [agent guide](${p.url}/docs/agents). This synthetic fixture is revision ${revision}.\n`, LICENSE: license, 'README.md': `# ${p.name}\n\nThis is a synthetic package fixture for tests. Install the local product from [its site](${p.url}), then read the [agent guide](${p.url}/docs/agents) to choose a project, inspect its current state, complete the requested task and verify its result. The fixture does not claim a published product release.\n` } };
}
function app(b = bundle('yaptake')) {
  const r = b.manifest.runtime; const sha = 'a'.repeat(64); const signature = `${'A'.repeat(86)}==`; const url = `https://yaptake.com/downloads/${sha}/Yaptake-${r.version}.zip`;
  const release = { schemaVersion: 1, release: { version: r.version, architecture: 'arm64', minimumMacOS: '26.0', sha256: sha, url, notarization: { status: 'Accepted', stapleValidated: true, gatekeeperAccepted: true }, sparkle: { length: 12345, edSignature: signature } } };
  const feed = `<rss><channel><item><sparkle:version>${r.build}</sparkle:version><sparkle:shortVersionString>${r.version}</sparkle:shortVersionString><sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion><sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements><enclosure url="${url}" length="12345" sparkle:edSignature="${signature}"/></item></channel></rss>`;
  return { b, release, feed };
}
function server(b = bundle(), { unpublished = false, mismatched = false } = {}) {
  const { release, feed } = app(b); const calls = [];
  if (mismatched) release.release.version = '0.0.1';
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/integrations/yaptake.json')) return json(b, { headers: { etag: '"source-1"' } });
    if (url.endsWith('/docs/agents')) return new Response(`<h1>${b.manifest.product.name} agent guide</h1>`);
    if (url.endsWith('/release.json')) return unpublished ? json({}, { status: 404 }) : json(release);
    if (url.endsWith('/appcast.xml')) return unpublished ? new Response('', { status: 404 }) : new Response(feed);
    throw new Error('Unexpected test network request');
  };
  return { fetchImpl, calls };
}

test('bounded bundle parsing rejects duplicate fields and malformed JSON', () => {
  assert.deepEqual(parseUnique('{"a":[{"b":1},true,null]}'), { a: [{ b: 1 }, true, null] });
  for (const raw of ['{"a":1,"a":2}', '{"a":{"x":1,"x":2}}', '[1,]', '{"a":1} trailing', '{"a":']) assert.throws(() => parseUnique(raw));
  assert.throws(() => validateBundle(' '.repeat(65537), 'yaptake'));
});
test('manifest identity, exact versions, executable and source paths are closed', () => {
  assert.doesNotThrow(() => validateBundle(bundle(), 'yaptake'));
  const prose = bundle(); prose.files['skills/yaptake/SKILL.md'] += '\nApply the same file:\n'; assert.doesNotThrow(() => validateBundle(prose, 'yaptake'));
  for (const mutate of [
    (b) => { b.manifest.product.url = 'https://yaptake.com.evil.test'; },
    (b) => { b.manifest.product.agentGuideUrl = 'https://yaptake.com/library/private'; },
    (b) => { b.manifest.runtime.version = 'latest'; },
    (b) => { b.manifest.runtime.install.type = 'npm'; },
    (b) => { b.manifest.mcp.args.push('--unsafe'); },
    (b) => { b.files['../secret'] = 'private'; },
    (b) => { b.files['skills/yaptake/run.sh'] = 'echo secret'; },
    (b) => { b.files['skills/yaptake/SKILL.md'] += '\n/Users/person/private.txt'; },
    (b) => { b.files['README.md'] += '\nhttps://github.com/hraness/yaptake/tree/main'; },
    (b) => { b.files['README.md'] += '\nhttps://github.com/hraness/sponge/tree/main'; },
    (b) => { b.files['README.md'] += '\nhttp://127.0.0.1:1234/token'; },
    (b) => { b.files['README.md'] += '\nhttps://yaptake.com/%40person'; },
    (b) => { b.files['README.md'] += '\nfile:///etc/private'; },
  ]) { const b = bundle(); mutate(b); assert.throws(() => validateBundle(b, 'yaptake')); }
});
test('portfolio facts require each exact product identity once', () => {
  assert.doesNotThrow(() => validatePortfolio(portfolio)); assert.doesNotThrow(() => validatePortfolio(catalogPortfolio));
  const p = structuredClone(portfolio); p.projects[0].url = 'https://wrong.test'; assert.throws(() => validatePortfolio(p));
});
test('a product name is the portfolio\'s own, so a rename needs no change here', () => {
  for (const name of ['Yaptake', 'YAPTAKE']) {
    const q = structuredClone(withYiii(portfolio)); q.projects.find((p) => p.id === 'yaptake').name = name;
    assert.doesNotThrow(() => validatePortfolio(q), name);
  }
  for (const name of ['', ' YAPTAKE', 'YAPTAKE\nnext', 'YAPTAKE\tnext', 'x'.repeat(81), 'YAPTAKE](https://example.test)', '<b>YAPTAKE</b>', 'YAPTAKE | Yaptake', 'YAPTAKE_', '/Users/person/YAPTAKE', 'Get YAPTAKE at https://example.test']) {
    const q = structuredClone(portfolio); q.projects.find((p) => p.id === 'yaptake').name = name;
    assert.throws(() => validatePortfolio(q), undefined, JSON.stringify(name));
  }
  const b = bundle('yaptake'); b.manifest.product.name = 'YAPTAKE'; assert.doesNotThrow(() => validateBundle(b, 'yaptake'));
  b.manifest.product.name = 'YAPTAKE\nnext'; assert.throws(() => validateBundle(b, 'yaptake'));
});
test('the public aicharts explorer is a known portfolio destination', () => {
  const existing = withYiii(portfolio);
  const chart = { id: 'aicharts', name: 'aicharts', url: 'https://aicharts.io', short: 'Compare coding models.', icon: '/products/aicharts/icon.png' };
  assert.doesNotThrow(() => validatePortfolio({ ...existing, projects: [...existing.projects, chart] }));
  assert.throws(() => validatePortfolio({ ...existing, projects: [...existing.projects, { ...chart, url: 'https://other.example' }] }));
});

test('OH is an admitted product entry with its exact address, listed in the portfolio', () => {
  const listed = withYiii(portfolio);
  assert.equal(listed.projects[0].id, 'oh');
  assert.doesNotThrow(() => validatePortfolio(listed));
  for (const mutate of [
    (q) => { q.projects[0].url = 'https://oh.example'; },
    (q) => { q.projects[0].url = 'https://www.oh.computer'; },
    (q) => { q.projects[0].icon = '/products/oh/icon.svg'; },
    (q) => { q.projects.push(structuredClone(q.projects[0])); },
  ]) { const q = structuredClone(listed); mutate(q); assert.throws(() => validatePortfolio(q)); }
});
test('a profile-only portfolio entry needs its exact identity and changes no package', async () => {
  const listed = withYiii(portfolio); assert.doesNotThrow(() => validatePortfolio(listed));
  for (const mutate of [
    (q) => { q.projects.at(-1).url = 'https://yiii.example'; },
    (q) => { q.projects.at(-1).name = 'yiii\nnext'; },
    (q) => { q.projects.at(-1).icon = '/products/yiii/icon.svg'; },
    (q) => { Object.assign(q.projects.at(-1), { id: 'lunar', icon: '/products/lunar/icon.png' }); },
    (q) => { q.projects.push(structuredClone(q.projects.at(-1))); },
    (q) => { q.projects.shift(); },
    (q) => { q.projects.at(-1).short = 'Practice at https://example.test/'; },
    (q) => { q.projects.at(-1).short = 'Export at https://yiii.io/api/export'; },
    (q) => { q.projects[q.projects.length - 1] = { ...q.projects[0], id: [q.projects[0].id] }; },
  ]) { const q = structuredClone(listed); mutate(q); assert.throws(() => validatePortfolio(q)); }
  { const q = structuredClone(listed); q.projects.at(-1).short = 'Practice at https://yiii.io/'; assert.doesNotThrow(() => validatePortfolio(q)); }
  { const q = structuredClone(listed); q.projects.at(-1).name = 'Yiii'; assert.doesNotThrow(() => validatePortfolio(q)); }
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const again = await reconcile({ portfolio: listed, state: first.state, bundles: first.bundles, selected: ['yaptake'], fetchImpl: async () => new Response(null, { status: 304 }) });
  assert.deepEqual(again.state, first.state);
  assert.deepEqual(render(first.state, first.bundles, listed), render(first.state, first.bundles, portfolio));
});
test('an empty admitted catalog needs no fingerprint migration or product version', () => {
  assert.doesNotThrow(() => checkPackageFingerprints(empty(), {}, portfolio));
  const plan = packages(empty(), render(empty(), {}, portfolio));
  assert.deepEqual(plan.products, []); assert.equal(plan.artifacts.SHA256SUMS.length, 0);
});
test('an unpublished or mismatched release preserves the working package', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  assert.equal(first.outcomes[0].status, 'updated');
  const next = bundle('yaptake', 2); next.manifest.runtime.version = '0.2.0'; next.manifest.runtime.build = '9';
  for (const option of [{ unpublished: true }, { mismatched: true }]) {
    const result = await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], ...server(next, option) });
    assert.deepEqual(result.state, first.state); assert.deepEqual(result.bundles, first.bundles); assert.equal(result.outcomes[0].status, 'pending');
  }
  const rollback = bundle('yaptake', 3); rollback.manifest.runtime.version = '0.0.9'; rollback.manifest.runtime.build = '7';
  assert.equal((await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], ...server(rollback) })).outcomes[0].status, 'pending');
});
test('unchanged source bytes and conditional 304 responses do not bump a package', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const s = server(); const again = await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], ...s });
  assert.deepEqual(again.state, first.state); assert.equal(again.changed, false); assert.equal(s.calls.length, 1);
  const conditional = async (_url, options) => { assert.equal(options.headers['if-none-match'], '"source-1"'); return new Response(null, { status: 304 }); };
  assert.equal((await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], fetchImpl: conditional })).outcomes[0].status, 'unchanged');
  await assert.rejects(download('https://yaptake.com/integrations/yaptake.json', { fetchImpl: async () => new Response('x'.repeat(65537)) }));
  await assert.rejects(reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake', 'yaptake'], ...server() }));
});
test('a legacy catalog acquires its rendered fingerprint once without changing its runtime', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const older = structuredClone(first.state); delete older.products.yaptake.packageFingerprint;
  older.products.yaptake.integrationFormat = 1; older.products.yaptake.presentationHash = 'a'.repeat(64);
  const current = await reconcile({ portfolio, state: older, bundles: first.bundles, selected: ['yaptake'], fetchImpl: async () => new Response(null, { status: 304 }) });
  assert.equal(current.outcomes[0].status, 'updated');
  assert.equal(current.state.products.yaptake.revision, 2);
  assert.equal(current.state.products.yaptake.runtimeVersion, first.state.products.yaptake.runtimeVersion);
  assert.equal(current.state.products.yaptake.contentHash, first.state.products.yaptake.contentHash);
  assert.equal(current.state.products.yaptake.packageFingerprint, first.state.products.yaptake.packageFingerprint);
  assert.equal(Object.hasOwn(current.state.products.yaptake, 'integrationFormat'), false);
  assert.equal(Object.hasOwn(current.state.products.yaptake, 'presentationHash'), false);
  assert.throws(() => packages(older, render(older, first.bundles, portfolio)));
  const again = await reconcile({ portfolio, state: current.state, bundles: current.bundles, selected: ['yaptake'], fetchImpl: async () => new Response(null, { status: 304 }) });
  assert.deepEqual(again.state, current.state);
});
test('renderer and metadata changes advance a cached package once without version or hash self-reference', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const renderer = (state, bundles, facts, ledger) => {
    const output = render(state, bundles, facts, ledger); const path = 'plugins/yaptake/plugin.json';
    const metadata = JSON.parse(output[path]);
    metadata.extensions['test.fingerprint'] = { renderedMetadata: true, integrationFingerprint: state.products.yaptake.packageFingerprint };
    output[path] = `${JSON.stringify(metadata, null, 2)}\n`; return output;
  };
  const options = { portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], renderer, fetchImpl: async () => new Response(null, { status: 304 }) };
  assert.throws(() => checkPackageFingerprints(first.state, first.bundles, portfolio, { renderer }), /Reconcile/);
  const updated = await reconcile(options); assert.equal(updated.state.products.yaptake.revision, 2);
  assert.equal(updated.state.products.yaptake.runtimeVersion, first.state.products.yaptake.runtimeVersion);
  assert.notEqual(updated.state.products.yaptake.packageFingerprint, first.state.products.yaptake.packageFingerprint);
  assert.equal(JSON.parse(renderer(updated.state, updated.bundles, portfolio)['plugins/yaptake/plugin.json']).version, '0.1.1');
  assert.doesNotThrow(() => checkPackageFingerprints(updated.state, updated.bundles, portfolio, { renderer }));
  const repeated = await reconcile({ ...options, state: updated.state, bundles: updated.bundles }); assert.deepEqual(repeated.state, updated.state);
  const differentDerivedValues = { ...updated.state.products.yaptake, revision: 99, packageFingerprint: 'f'.repeat(64) };
  assert.equal(renderedPackageFingerprint('yaptake', differentDerivedValues, updated.bundles.yaptake, portfolio, { renderer }), updated.state.products.yaptake.packageFingerprint);
});
test('ZIP encoding changes advance a cached package while tooling-only release changes preserve it', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const archive = (files) => Buffer.concat([zip(files), Buffer.from('synthetic archive encoding change')]);
  const options = { portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], archive, fetchImpl: async () => new Response(null, { status: 304 }) };
  const changed = await reconcile(options); assert.equal(changed.state.products.yaptake.revision, 2);
  assert.notEqual(changed.state.products.yaptake.packageFingerprint, first.state.products.yaptake.packageFingerprint);
  assert.deepEqual((await reconcile({ ...options, state: changed.state, bundles: changed.bundles })).state, changed.state);
  const output = render(first.state, first.bundles, portfolio);
  const oldTools = packages(first.state, output, { toolkitHash: 'a'.repeat(64) });
  const newTools = packages(first.state, output, { toolkitHash: 'b'.repeat(64) });
  assert.notEqual(oldTools.tag, newTools.tag); assert.deepEqual(oldTools.products, newTools.products);
});
test('changed product presentation advances its plugin even when the source returns 304', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const changed = structuredClone(portfolio); changed.projects.find((p) => p.id === 'yaptake').short = 'Cut video by words on your Mac.';
  const options = { portfolio: changed, state: first.state, bundles: first.bundles, selected: ['yaptake'], fetchImpl: async () => new Response(null, { status: 304 }) };
  const updated = await reconcile(options);
  assert.equal(updated.state.products.yaptake.revision, 2);
  assert.equal(updated.state.products.yaptake.contentHash, first.state.products.yaptake.contentHash);
  const before = packages(first.state, render(first.state, first.bundles, portfolio));
  const after = packages(updated.state, render(updated.state, updated.bundles, changed));
  assert.notEqual(after.products[0].sha256, before.products[0].sha256);
  assert.equal(after.products[0].version, '0.1.1');
  const repeated = await reconcile({ ...options, state: updated.state, bundles: updated.bundles });
  assert.deepEqual(repeated.state, updated.state);
});
test('one product description changes only that product fingerprint and integration version', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const textmock = bundle('textmock');
  const both = await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['textmock'], fetchImpl: async (url) => {
    if (url.endsWith('/integrations/textmock.json')) return json(textmock);
    if (url.endsWith('/docs/agents')) return new Response(textmock.manifest.product.name);
    return new Response(textmock.files['scripts/textmock-link.mjs']);
  } });
  const changed = structuredClone(portfolio); changed.projects.find((product) => product.id === 'yaptake').short = 'Cut video and captions on your Mac.';
  const updated = await reconcile({ portfolio: changed, state: both.state, bundles: both.bundles, selected: ['textmock', 'yaptake'], fetchImpl: async () => new Response(null, { status: 304 }) });
  assert.ok(both.state.products.textmock, 'Textmock is admitted before the comparison');
  assert.deepEqual(updated.state.products.textmock, both.state.products.textmock);
  assert.equal(updated.state.products.yaptake.revision, both.state.products.yaptake.revision + 1);
  assert.notEqual(updated.state.products.yaptake.packageFingerprint, both.state.products.yaptake.packageFingerprint);
});
test('Textmock accepts only its bounded helper and preserves it in standalone skill installs', async () => {
  const b = bundle('textmock'); const helper = b.files['scripts/textmock-link.mjs'];
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith('/integrations/textmock.json')) return json(b);
    if (url.endsWith('/docs/agents')) return new Response(`${b.manifest.product.name} agent guide`);
    if (url.endsWith('/integrations/textmock-link.mjs')) return new Response(helper);
    throw new Error('The web integration must not request a private runtime');
  };
  const result = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['textmock'], fetchImpl });
  assert.equal(result.outcomes[0].status, 'updated');
  assert.equal(result.state.products.textmock.qualification.helperHash, digest(helper));
  const output = render(result.state, result.bundles, portfolio);
  for (const path of ['plugins/textmock/scripts/textmock-link.mjs', 'plugins/textmock/skills/textmock/scripts/textmock-link.mjs', 'skills/textmock/scripts/textmock-link.mjs']) assert.equal(output[path], helper);
  assert.ok(!Object.keys(output).some((path) => path.includes('/mcp.json') || path.includes('/.mcp.json')));
  assert.deepEqual(calls, ['https://textmock.com/integrations/textmock.json', 'https://textmock.com/docs/agents', 'https://textmock.com/integrations/textmock-link.mjs']);
  for (const mutate of [
    (copy) => { copy.files['scripts/textmock-link.mjs'] = 'x'.repeat(16385); },
    (copy) => { copy.files['scripts/another-helper.mjs'] = helper; },
    (copy) => { copy.manifest.runtime.helper.path = 'https://evil.test/script.mjs'; },
    (copy) => { copy.manifest.mcp = { command: 'textmock', args: ['mcp'] }; },
  ]) { const copy = structuredClone(b); mutate(copy); assert.throws(() => validateBundle(copy, 'textmock')); }
  const changed = structuredClone(b); changed.files['README.md'] += '\nA changed synthetic introduction.\n';
  const mismatch = await reconcile({ portfolio, state: result.state, bundles: result.bundles, selected: ['textmock'], fetchImpl: async (url) => url.endsWith('/integrations/textmock.json') ? json(changed) : url.endsWith('/docs/agents') ? new Response('Textmock guide') : new Response(`${helper}// different public file\n`) });
  assert.equal(mismatch.outcomes[0].status, 'pending'); assert.deepEqual(mismatch.state, result.state);
});
test('the Textmock encoder URL template is allowed only in its exact selected script', () => {
  // This is the literal URL-construction line in the product-owned helper.
  const template = 'return `https://textmock.com/s#${fragment}`;\n';
  const b = bundle('textmock'); b.files['scripts/textmock-link.mjs'] = template;
  assert.doesNotThrow(() => validateBundle(b, 'textmock'));
  for (const value of ['return `https://textmock.com/s#1.eJx_PRIVATE_PAYLOAD`;', 'return `https://textmock.com/s#${other}`;', 'return `https://textmock.com.evil.test/s#${fragment}`;']) {
    const copy = structuredClone(b); copy.files['scripts/textmock-link.mjs'] = value; assert.throws(() => validateBundle(copy, 'textmock'));
  }
  const prose = structuredClone(b); prose.files['README.md'] += template; assert.throws(() => validateBundle(prose, 'textmock'));
  const skill = structuredClone(b); skill.files['skills/textmock/SKILL.md'] += template; assert.throws(() => validateBundle(skill, 'textmock'));
});
test('withdrawn DAWN and retired Sponge packages cannot be admitted, generated or published again', async () => {
  const dawnFacts = catalogPortfolio.projects.find((p) => p.id === 'dawn');
  assert.doesNotThrow(() => validatePortfolio({ ...portfolio, projects: [...portfolio.projects, dawnFacts] }));
  assert.throws(() => validatePortfolio({ ...portfolio, projects: [...portfolio.projects, { id: 'sponge', name: 'Sponge', url: 'https://sponge.computer', short: 'Save web articles.', icon: '/products/sponge/icon.png' }] }));
  const history = JSON.parse(await readFile(new URL('../publication-ledger.json', import.meta.url), 'utf8'));
  for (const id of ['dawn', 'sponge']) {
    assert.throws(() => validateBundle({}, id), /Unknown product/);
    let called = false;
    await assert.rejects(reconcile({ portfolio, state: empty(), bundles: {}, selected: [id], fetchImpl: async () => { called = true; } }), /Invalid selected/);
    assert.equal(called, false);
    assert.throws(() => render({ schemaVersion: 1, products: { [id]: {} } }, {}, portfolio), /Unknown admitted product/);
    const previous = history.publications.find((p) => p.product === id);
    assert.deepEqual(appendPublications(history, [previous]), history);
    assert.throws(() => appendPublications(history, [{ ...previous, id: `${id}-future` }]), /withdrawn/);
  }
});

test('app admission binds version, build, platform, URL, archive hash and Sparkle signature', () => {
  const { b, release, feed } = app(); assert.equal(verifyApp(b, release, feed).sha256, 'a'.repeat(64));
  for (const mutate of [
    (r) => { r.release.version = '0.2.0'; },
    (r) => { r.release.sha256 = 'b'.repeat(64); },
    (r) => { r.release.notarization.stapleValidated = false; },
    (r) => { r.release.sparkle.edSignature = 'B'.repeat(88); },
    (r) => { r.release.sparkle.length = 12344; },
  ]) { const r = structuredClone(release); mutate(r); assert.throws(() => verifyApp(b, r, feed)); }
  assert.throws(() => verifyApp(b, release, feed.replace('<sparkle:version>8', '<sparkle:version>7')));
  assert.throws(() => verifyApp(b, release, '<!DOCTYPE x>' + feed));
});
test('an app source ahead of its published build preserves the working plugin', async () => {
  const { b, release, feed } = app(); let next = b;
  const fetchImpl = async (url) => url.endsWith('/integrations/yaptake.json') ? json(next) : url.endsWith('/docs/agents') ? new Response(`${b.manifest.product.name} agent guide`) : url.endsWith('/release.json') ? json(release) : new Response(feed);
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], fetchImpl });
  assert.equal(first.outcomes[0].status, 'updated');
  next = structuredClone(b); next.manifest.runtime.build = '9';
  const ahead = await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], fetchImpl });
  assert.equal(ahead.outcomes[0].status, 'pending'); assert.deepEqual(ahead.state, first.state); assert.deepEqual(ahead.bundles, first.bundles);
  next.manifest.runtime.build = '7';
  const rollback = await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], fetchImpl });
  assert.equal(rollback.outcomes[0].status, 'pending'); assert.deepEqual(rollback.state, first.state);
});
test('generated root skills and standalone copies match and client routes stay inside each plugin', async () => {
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const output = render(first.state, first.bundles, portfolio);
  assert.equal(output['skills/yaptake/SKILL.md'], output['plugins/yaptake/skills/yaptake/SKILL.md']);
  assert(output['plugins/yaptake/README.md'].startsWith(first.bundles.yaptake.files['README.md'].trimEnd()));
  assert(output['plugins/yaptake/README.md'].includes('/plugin install yaptake --marketplace hraness/product-skills'));
  const portable = JSON.parse(output['plugins/yaptake/plugin.json']);
  assert.equal(portable.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(portable.extensions['com.openai'].requires_local_executor, true);
  const marketplace = JSON.parse(output['.agents/plugins/marketplace.json']);
  assert.equal(marketplace.plugins[0].source.path, './plugins/yaptake');
  for (const client of ['claude', 'cursor', 'codex']) assert.equal(JSON.parse(output[`plugins/yaptake/.${client}-plugin/plugin.json`]).skills, './skills/');
  assert.deepEqual(JSON.parse(output['plugins/yaptake/mcp.json']).mcpServers.yaptake, { type: 'stdio', command: 'yaptake', args: ['mcp'] });
  const next = bundle('yaptake', 2); const updated = await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], ...server(next) });
  assert.equal(JSON.parse(render(updated.state, updated.bundles, portfolio)['plugins/yaptake/plugin.json']).version, '0.1.1');
  const noMcp = bundle('textmock'); delete noMcp.manifest.mcp; assert.doesNotThrow(() => validateBundle(noMcp, 'textmock'));
});
test('ZIP artifacts are deterministic, independent of file insertion order and reject escapes', async (t) => {
  assert.deepEqual(zip({ 'b.txt': 'second', 'a.txt': 'first' }), zip({ 'a.txt': 'first', 'b.txt': 'second' }));
  assert.equal(digest(zip({ 'README.md': 'An original archive fixture.\\n' })), 'd6de2a316fe6179f155c99766d3210d2f2e34745f56c6ace4603d9e00fe7e959');
  assert.throws(() => zip({ '../secret': 'no' }));
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const output = render(first.state, first.bundles, portfolio);
  const plan = packages(first.state, output);
  assert.equal(digest(plan.artifacts['yaptake-0.1.0.zip']), plan.products[0].sha256);
  assert.equal(digest(plan.artifacts['yaptake-0.1.0.mcpb']), plan.products[0].mcpb.sha256); assert.equal(plan.products[0].mcpb.file, 'yaptake-0.1.0.mcpb');
  assert.equal(plan.artifacts.SHA256SUMS.toString(), `${plan.products[0].sha256}  yaptake-0.1.0.zip\n${plan.products[0].mcpb.sha256}  yaptake-0.1.0.mcpb\n`);
  assert.ok(plan.artifacts['yaptake-0.1.0.zip'].includes(Buffer.from('.claude-plugin/plugin.json')));
  const helper = packages(first.state, output, { toolkitHash: 'a'.repeat(64) });
  assert.notEqual(helper.tag, plan.tag); assert.deepEqual(helper.products, plan.products);
  const root = await mkdtemp(join(tmpdir(), 'rendered-check-')); const outside = await mkdtemp(join(tmpdir(), 'rendered-outside-'));
  t.after(() => rm(root, { recursive: true, force: true })); t.after(() => rm(outside, { recursive: true, force: true }));
  await writeRendered(root, output); await checkRendered(root, output);
  const unknown = join(root, 'plugins/yaptake/unreviewed.mjs'); await writeFile(unknown, '// Unreviewed fixture.\n');
  await assert.rejects(checkRendered(root, output), /Unexpected package/); await rm(unknown);
  await cp(join(root, 'skills'), join(outside, 'copy'), { recursive: true });
  await rm(join(root, 'skills'), { recursive: true }); await symlink(join(outside, 'copy'), join(root, 'skills'));
  await assert.rejects(checkRendered(root, output), /regular directories/);
});
test('only immutable public GitHub release readback can add an idempotent publication', async () => {
  const entry = { id: 'yaptake-github-test', product: 'yaptake', channel: 'github', publishedAt: '2026-11-14T20:00:00.000Z', url: 'https://github.com/hraness/product-skills/releases/tag/integrations-test', version: '0.1.0', contentHash: 'a'.repeat(64) };
  const ledger = { schemaVersion: 1, publications: [] }; const appended = appendPublications(ledger, [entry]);
  assert.deepEqual(appendPublications(appended, [entry]), appended);
  assert.throws(() => checkLedgerAppendOnly(appended, ledger));
  assert.doesNotThrow(() => checkLedgerAppendOnly(ledger, appended));
  assert.throws(() => appendPublications(appended, [{ ...entry, version: '0.2.0' }]));
  assert.throws(() => validateLedger({ schemaVersion: 1, publications: [{ ...entry, status: 'planned' }] }));
  const plan = { tag: 'integrations-test', products: [{ id: 'yaptake', file: 'yaptake-0.1.0.zip', version: '0.1.0', sha256: 'a'.repeat(64) }] };
  const release = { tag_name: plan.tag, draft: false, immutable: true, published_at: '2026-11-14T20:00:00Z', html_url: entry.url, assets: [{ name: plan.products[0].file, digest: `sha256:${'a'.repeat(64)}`, browser_download_url: `https://github.com/hraness/product-skills/releases/download/${plan.tag}/${plan.products[0].file}` }] };
  const fetchImpl = async (url) => json(url.endsWith('/product-skills') ? { full_name: 'hraness/product-skills', private: false } : release);
  const verified = await recordGithub(ledger, plan, { fetchImpl }); assert.equal(verified.publications[0].publishedAt, entry.publishedAt);
  assert.deepEqual(await recordGithub(verified, plan, { fetchImpl }), verified);
  release.immutable = false; await assert.rejects(recordGithub(ledger, plan, { fetchImpl })); release.immutable = true;
  release.assets[0].digest = `sha256:${'b'.repeat(64)}`; await assert.rejects(recordGithub(ledger, plan, { fetchImpl }));
});
test('a ClawHub publication pins its product, version, skill fingerprint and public page', () => {
  const fingerprint = 'a72ab99bd5d23fc589a7519b8e063f4c4fcc0fc825513a8a6f260c73fdfd82ca';
  const entry = { id: clawhubPublicationId('textmock', '0.1.1', fingerprint), product: 'textmock', channel: 'clawhub', publishedAt: '2026-11-15T17:17:19.247Z', url: clawhubPublicationUrl('textmock'), version: '0.1.1', contentHash: fingerprint };
  assert.equal(entry.id, 'textmock-clawhub-0-1-1-a72ab99b'); assert.equal(entry.url, 'https://clawhub.ai/hraness/skills/textmock');
  const ledger = appendPublications({ schemaVersion: 1, publications: [] }, [entry]); assert.deepEqual(appendPublications(ledger, [entry]), ledger);
  for (const change of [{ product: 'sponge' }, { id: `${entry.id}-other` }, { version: '0.1.2' }, { contentHash: 'b'.repeat(64) }, { url: 'https://clawhub.ai/hraness/skills/sponge' }, { url: 'https://clawhub.ai/someone/skills/textmock' }, { url: `${entry.url}?version=0.1.1` }, { url: 'https://github.com/hraness/product-skills' }, { publishedAt: '2999-01-01T00:00:00.000Z' }]) {
    assert.throws(() => validateLedger({ schemaVersion: 1, publications: [{ ...entry, ...change }] }), undefined, JSON.stringify(change));
  }
  assert.throws(() => validateLedger({ schemaVersion: 1, publications: [{ ...entry, id: 'textmock-github-test', channel: 'github' }] }), /public allowlist/);
  assert.throws(() => clawhubPublicationId('textmock', '0.1.1', fingerprint.toUpperCase()));
  for (const id of ['unknown', 'dawn', 'sponge']) { assert.throws(() => clawhubPublicationId(id, '0.1.1', fingerprint)); assert.throws(() => clawhubPublicationUrl(id)); }
});

test('Claude manifests carry only the listing links each product site serves', async () => {
  const { LISTING_LINKS, PRODUCTS } = await import('../scripts/distribution.mjs');
  assert.deepEqual(Object.keys(LISTING_LINKS).sort(), Object.keys(PRODUCTS).sort());
  for (const [id, links] of Object.entries(LISTING_LINKS)) {
    assert.ok(links.privacyPolicyUrl, `${id} needs a privacy policy`);
    for (const url of Object.values(links)) assert.equal(new URL(url).origin, PRODUCTS[id].url);
    const manifest = JSON.parse(await readFile(new URL(`../plugins/${id}/.claude-plugin/plugin.json`, import.meta.url), 'utf8'));
    for (const key of ['privacyPolicyUrl', 'supportUrl', 'termsOfServiceUrl']) assert.equal(manifest[key], links[key]);
  }
});

// OH moved from oh.computer to ohputer.com. oh.computer redirects most paths there with a same-path 308.
const OH_LEGACY = 'https://oh.computer'; const OH_CURRENT = 'https://ohputer.com';
function ohBundle(origin = OH_CURRENT, { skillOrigin = origin, readmeOrigin = origin, guideOrigin = origin, installOrigin = origin } = {}) {
  const p = portfolio.projects.find((project) => project.id === 'oh');
  return { schemaVersion: 1, manifest: { schemaVersion: 1, product: { id: 'oh', name: p.name, url: origin, description: p.short, agentGuideUrl: `${guideOrigin}/docs/agents` }, runtime: { command: 'oh-router', version: '0.2.87', build: '99', install: { type: 'app', url: installOrigin }, platform: { os: 'macos', architecture: 'arm64', minimumVersion: '15.0' } }, license: 'MIT' }, files: { 'skills/oh/SKILL.md': `---\nname: oh\ndescription: Use ${p.name} for a local product task.\n---\n\nInstall [${p.name}](${skillOrigin}), then read the [agent guide](${skillOrigin}/docs/agents) and the [CLI reference](${skillOrigin}/docs/cli).\n`, LICENSE: license, 'README.md': `# ${p.name}\n\nThis is a synthetic package fixture for tests. Install the local product from [its site](${readmeOrigin}), then read the [agent guide](${readmeOrigin}/docs/agents) to choose a project, inspect its current state, complete the requested task and verify its result. The fixture does not claim a published product release.\n` } };
}
function ohRelease(archiveOrigin = OH_CURRENT, enclosureOrigin = archiveOrigin) {
  const sha = 'c'.repeat(64); const signature = `${'C'.repeat(86)}==`; const url = (origin) => `${origin}/downloads/${sha}/OH-0.2.87.zip`;
  const release = { schemaVersion: 1, release: { version: '0.2.87', architecture: 'arm64', minimumMacOS: '15.0', sha256: sha, url: url(archiveOrigin), notarization: { status: 'Accepted', stapleValidated: true, gatekeeperAccepted: true }, sparkle: { length: 4321, edSignature: signature } } };
  const feed = `<rss><channel><item><sparkle:version>99</sparkle:version><sparkle:shortVersionString>0.2.87</sparkle:shortVersionString><sparkle:minimumSystemVersion>15.0</sparkle:minimumSystemVersion><sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements><enclosure url="${url(enclosureOrigin)}" length="4321" sparkle:edSignature="${signature}"/></item></channel></rss>`;
  return { release, feed };
}
test('OH addresses resolve to ohputer.com, with oh.computer accepted only as its legacy origin', () => {
  assert.equal(PRODUCTS.oh.url, OH_CURRENT); assert.deepEqual(productOrigins('oh'), [OH_CURRENT, OH_LEGACY]); assert.deepEqual(productOrigins('yaptake'), ['https://yaptake.com']);
  assert.equal(canonicalUrl('oh', `${OH_LEGACY}/docs/agents`), `${OH_CURRENT}/docs/agents`); assert.equal(canonicalUrl('oh', OH_LEGACY), OH_CURRENT);
  for (const value of [`${OH_CURRENT}/docs/agents`, OH_CURRENT, 'https://www.oh.computer/docs/agents', 'https://oh.computer.example.test/docs/agents']) assert.equal(canonicalUrl('oh', value), value);
  assert.equal(canonicalUrl('yaptake', `${OH_LEGACY}/docs/agents`), `${OH_LEGACY}/docs/agents`);
  for (const id of ['dawn', 'sponge']) assert.throws(() => productOrigins(id));
});
test('an OH record on either origin is admitted when its product, install and guide addresses agree', () => {
  assert.doesNotThrow(() => validateBundle(ohBundle(OH_CURRENT), 'oh'));
  assert.doesNotThrow(() => validateBundle(ohBundle(OH_LEGACY), 'oh'));
  // OH 0.2.87 names oh.computer in its manifest and README while its skill links only ohputer.com.
  assert.doesNotThrow(() => validateBundle(ohBundle(OH_LEGACY, { skillOrigin: OH_CURRENT }), 'oh'));
  assert.doesNotThrow(() => validateBundle(ohBundle(OH_CURRENT, { readmeOrigin: OH_LEGACY }), 'oh'));
  for (const [label, b] of [
    ['guide on the other origin', ohBundle(OH_CURRENT, { guideOrigin: OH_LEGACY })],
    ['guide on the other origin', ohBundle(OH_LEGACY, { guideOrigin: OH_CURRENT })],
    ['install on the other origin', ohBundle(OH_LEGACY, { installOrigin: OH_CURRENT })],
    ['install on the other origin', ohBundle(OH_CURRENT, { installOrigin: OH_LEGACY })],
    ['www product', ohBundle('https://www.ohputer.com')],
    ['www legacy product', ohBundle('https://www.oh.computer')],
    ['lookalike product', ohBundle('https://ohputer.com.example.test')],
    ['plain http product', ohBundle('http://ohputer.com')],
    ['www skill link', ohBundle(OH_CURRENT, { skillOrigin: 'https://www.ohputer.com' })],
    ['www README link', ohBundle(OH_CURRENT, { readmeOrigin: 'https://www.oh.computer' })],
    ['other host in the skill', ohBundle(OH_CURRENT, { skillOrigin: 'https://oh.example' })],
  ]) assert.throws(() => validateBundle(b, 'oh'), undefined, label);
  const elsewhere = ohBundle(OH_CURRENT); elsewhere.files['skills/oh/SKILL.md'] = elsewhere.files['skills/oh/SKILL.md'].replaceAll(`${OH_CURRENT}/docs/agents`, `${OH_CURRENT}/docs/start`);
  assert.throws(() => validateBundle(elsewhere, 'oh'), /guide mismatch/);
  // A legacy origin belongs to its own product only.
  const yaptake = bundle('yaptake'); yaptake.files['README.md'] += `\nSee ${OH_LEGACY}/docs/agents.\n`; assert.throws(() => validateBundle(yaptake, 'yaptake'), /allowlist/);
});
test('the portfolio may name OH on either origin and nothing else', () => {
  for (const url of [OH_CURRENT, OH_LEGACY]) { const q = structuredClone(withYiii(portfolio)); q.projects.find((p) => p.id === 'oh').url = url; assert.doesNotThrow(() => validatePortfolio(q), url); }
  for (const url of ['https://www.ohputer.com', 'https://www.oh.computer', `${OH_CURRENT}/`, 'http://ohputer.com', 'https://ohputer.com.example.test', 'https://ohrouter.com']) {
    const q = structuredClone(portfolio); q.projects.find((p) => p.id === 'oh').url = url; assert.throws(() => validatePortfolio(q), /identity/, url);
  }
  const q = structuredClone(portfolio); q.projects.find((p) => p.id === 'yaptake').url = OH_LEGACY; assert.throws(() => validatePortfolio(q), /identity/);
});
test('OH app admission binds its archive on either origin to the matching appcast enclosure', () => {
  for (const origin of [OH_CURRENT, OH_LEGACY]) { const { release, feed } = ohRelease(origin); assert.equal(verifyApp(ohBundle(OH_LEGACY), release, feed).sha256, 'c'.repeat(64), origin); }
  { const { release, feed } = ohRelease(OH_LEGACY); assert.doesNotThrow(() => verifyApp(ohBundle(OH_CURRENT), release, feed)); }
  { const { release, feed } = ohRelease(OH_CURRENT, OH_LEGACY); assert.throws(() => verifyApp(ohBundle(OH_CURRENT), release, feed)); }
  for (const origin of ['https://www.ohputer.com', 'https://www.oh.computer', 'https://yaptake.com']) { const { release, feed } = ohRelease(origin); assert.throws(() => verifyApp(ohBundle(OH_CURRENT), release, feed), /allowlist/, origin); }
});
test('OH is read from ohputer.com without redirects, and generated metadata links ohputer.com', async () => {
  // OH's record still names oh.computer; the site serves every path on ohputer.com.
  const source = ohBundle(OH_LEGACY, { skillOrigin: OH_CURRENT }); const { release, feed } = ohRelease(OH_LEGACY); const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url); assert.equal(options.redirect, 'error', url);
    if (!url.startsWith(`${OH_CURRENT}/`)) return new Response(null, { status: 308, headers: { location: url.replace(OH_LEGACY, OH_CURRENT) } });
    if (url === `${OH_CURRENT}/integrations/oh.json`) return json(source, { headers: { etag: '"oh-1"' } });
    if (url === `${OH_CURRENT}/docs/agents`) return new Response(`<h1>${source.manifest.product.name} agent guide</h1>`);
    if (url === `${OH_CURRENT}/release.json`) return json(release);
    if (url === `${OH_CURRENT}/appcast.xml`) return new Response(feed);
    throw new Error(`Unexpected test network request ${url}`);
  };
  const result = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['oh'], fetchImpl });
  assert.equal(result.outcomes[0].status, 'updated', JSON.stringify(result.outcomes));
  assert.deepEqual(calls, [`${OH_CURRENT}/integrations/oh.json`, `${OH_CURRENT}/docs/agents`, `${OH_CURRENT}/release.json`, `${OH_CURRENT}/appcast.xml`]);
  // A guide that only answers on the legacy origin would redirect, which stays refused.
  const legacyOnly = async (url, options) => url === `${OH_CURRENT}/docs/agents` ? new Response(null, { status: 308 }) : fetchImpl(url, options);
  assert.equal((await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['oh'], fetchImpl: legacyOnly })).outcomes[0].status, 'pending');
  // Every address in a generated file, compared by parsed origin.
  const linkedOrigins = (text) => [...text.matchAll(/https?:\/\/[^\s"'()<>\]`]+/g)].map((match) => new URL(match[0]).origin);
  for (const origin of [OH_LEGACY, OH_CURRENT]) {
    const facts = structuredClone(portfolio); facts.projects.find((p) => p.id === 'oh').url = origin;
    const output = render(result.state, result.bundles, facts); const name = facts.projects.find((p) => p.id === 'oh').name;
    for (const path of ['plugins/oh/plugin.json', 'plugins/oh/.codex-plugin/plugin.json', 'plugins/oh/.claude-plugin/plugin.json', 'plugins/oh/.cursor-plugin/plugin.json', 'directory/claude/oh/.claude-plugin/plugin.json']) {
      const manifest = JSON.parse(output[path]); assert.equal(manifest.homepage, `${OH_CURRENT}/docs/agents`, path);
      assert.ok(linkedOrigins(output[path]).every((linked) => linked !== OH_LEGACY), path);
    }
    assert.equal(JSON.parse(output['plugins/oh/plugin.json']).extensions['com.openai'].interface.websiteURL, OH_CURRENT);
    assert.equal(JSON.parse(output['plugins/oh/.codex-plugin/plugin.json']).interface.websiteURL, OH_CURRENT);
    assert.equal(JSON.parse(output['plugins/oh/.claude-plugin/plugin.json']).privacyPolicyUrl, `${OH_CURRENT}/privacy`);
    assert.equal(output['README.md'].split('\n').find((line) => line.startsWith(`- [${name}](https:`)), `- [${name}](${OH_CURRENT}): ${facts.projects.find((p) => p.id === 'oh').short}`, origin);
    assert.ok(linkedOrigins(output['README.md']).every((linked) => linked !== OH_LEGACY), origin);
    // The product's own files stay as it wrote them.
    assert.equal(output['plugins/oh/skills/oh/SKILL.md'], source.files['skills/oh/SKILL.md']); assert.ok(output['plugins/oh/README.md'].startsWith(source.files['README.md'].trimEnd()));
  }
});
