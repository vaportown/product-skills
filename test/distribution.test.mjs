import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRODUCTS, appendPublications, canonicalUrl, checkLedgerAppendOnly, checkPackageFingerprints, checkRendered, clawhubPublicationId, clawhubPublicationUrl, digest, download, packages, parseUnique, productOrigins, reconcile as reconcileSources, recordGithub, render, renderedPackageFingerprint, validateBundle, validateLedger, validatePortfolio, verifyApp, writeRendered, zip } from '../scripts/distribution.mjs';
import { PACKAGE_NAMES, earlierNames, packageProduct } from '../scripts/package-names.mjs';
import { directoryUrl, initialDirectoryObservations, sourceSkillIdentity } from '../scripts/skills-sh-observer.mjs';
import { withOriginalIcon } from './fixtures/listing-icon.mjs';
const reconcile = (options) => reconcileSources({ ...options, fetchImpl: withOriginalIcon(options.fetchImpl ?? fetch) });


const license = await readFile(new URL('../LICENSE', import.meta.url), 'utf8');
// The two products' facts. The committed catalog may also list profile-only entries.
const catalogPortfolio = JSON.parse(await readFile(new URL('../catalog/portfolio.json', import.meta.url), 'utf8'));
const portfolio = { ...catalogPortfolio, projects: catalogPortfolio.projects.filter((p) => Object.hasOwn(PRODUCTS, p.id)) };
const withYiii = (facts) => ({ ...facts, projects: [...structuredClone(facts.projects), { id: 'yiii', name: 'yiii', url: 'https://yiii.io', short: 'Learn languages faster (ZH + EN).', icon: '/products/yiii/icon.png' }] });
const empty = () => ({ schemaVersion: 1, products: {} });
const json = (value, options) => new Response(JSON.stringify(value), options);
function bundle(id = 'yaptake', revision = 1, name = PACKAGE_NAMES[id].at(-1)) {
  const p = portfolio.projects.find((p) => p.id === id);
  const runtime = id === 'textmock' ? { command: 'textmock-link', version: '1.0.0', versionScope: 'helper', install: { type: 'web', url: 'https://textmock.com' }, helper: { path: 'scripts/textmock-link.mjs', node: '>=24.0.0' } } : { command: 'vaporcut', version: '0.1.0', build: '8', install: { type: 'app', url: p.url }, platform: { os: 'macos', architecture: 'arm64', minimumVersion: '26.0' } };
  const extras = id === 'textmock' ? { 'scripts/textmock-link.mjs': '// A synthetic encoder fixture, not the product implementation.\nexport const version = \"1.0.0\";\n' } : {};
  return { schemaVersion: 1, manifest: { schemaVersion: 1, product: { id: name, name: p.name, url: p.url, description: p.short, agentGuideUrl: `${p.url}/docs/agents` }, runtime, ...(id === 'yaptake' ? { mcp: { command: runtime.command, args: ['mcp'] } } : {}), license: 'MIT' }, files: { ...extras, [`skills/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: Use ${p.name} for a local product task.\n---\n\nRead the [agent guide](${p.url}/docs/agents). This synthetic fixture is revision ${revision}.\n`, LICENSE: license, 'README.md': `# ${p.name}\n\nThis is a synthetic package fixture for tests. Install the local product from [its site](${p.url}), then read the [agent guide](${p.url}/docs/agents) to choose a project, inspect its current state, complete the requested task and verify its result. The fixture does not claim a published product release.\n` } };
}
function app(b = bundle('yaptake')) {
  const r = b.manifest.runtime; const sha = 'a'.repeat(64); const signature = `${'A'.repeat(86)}==`;
  const origin = b.manifest.product.url;
  const archive = origin === PRODUCTS.yaptake.url ? 'VaporCut' : 'Yaptake';
  const url = `${origin}/downloads/${sha}/${archive}-${r.version}.zip`;
  const release = { schemaVersion: 1, release: { version: r.version, architecture: 'arm64', minimumMacOS: '26.0', sha256: sha, url, notarization: { status: 'Accepted', stapleValidated: true, gatekeeperAccepted: true }, sparkle: { length: 12345, edSignature: signature } } };
  const feed = `<rss><channel><item><sparkle:version>${r.build}</sparkle:version><sparkle:shortVersionString>${r.version}</sparkle:shortVersionString><sparkle:minimumSystemVersion>26.0</sparkle:minimumSystemVersion><sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements><enclosure url="${url}" length="12345" sparkle:edSignature="${signature}"/></item></channel></rss>`;
  return { b, release, feed };
}
function server(b = bundle(), { unpublished = false, mismatched = false } = {}) {
  const { release, feed } = app(b); const calls = [];
  if (mismatched) release.release.version = '0.0.1';
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/integrations/vaporcut.json')) return json(b, { headers: { etag: '"source-1"' } });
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
  const prose = bundle(); prose.files['skills/vaporcut/SKILL.md'] += '\nApply the same file:\n'; assert.doesNotThrow(() => validateBundle(prose, 'yaptake'));
  for (const mutate of [
    (b) => { b.manifest.product.url = 'https://vaporcut.com.evil.test'; },
    (b) => { b.manifest.product.agentGuideUrl = 'https://vaporcut.com/library/private'; },
    (b) => { b.manifest.runtime.version = 'latest'; },
    (b) => { b.manifest.runtime.install.type = 'npm'; },
    (b) => { b.manifest.mcp.args.push('--unsafe'); },
    (b) => { b.files['../secret'] = 'private'; },
    (b) => { b.files['skills/vaporcut/run.sh'] = 'echo secret'; },
    (b) => { b.files['skills/vaporcut/SKILL.md'] += '\n/Users/person/private.txt'; },
    (b) => { b.files['README.md'] += '\nhttps://github.com/hraness/yaptake/tree/main'; },
    (b) => { b.files['README.md'] += '\nhttps://github.com/vaportown/vaporcut/tree/main'; },
    (b) => { b.files['README.md'] += '\nhttps://github.com/vaportown/yaptake/tree/main'; },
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
  for (const name of ['VaporCut', 'Yaptake', 'YAPTAKE']) {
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
    const output = render(state, bundles, facts, ledger); const path = 'plugins/vaporcut/plugin.json';
    const metadata = JSON.parse(output[path]);
    metadata.extensions['test.fingerprint'] = { renderedMetadata: true, integrationFingerprint: state.products.yaptake.packageFingerprint };
    output[path] = `${JSON.stringify(metadata, null, 2)}\n`; return output;
  };
  const options = { portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], renderer, fetchImpl: async () => new Response(null, { status: 304 }) };
  assert.throws(() => checkPackageFingerprints(first.state, first.bundles, portfolio, { renderer }), /Reconcile/);
  const updated = await reconcile(options); assert.equal(updated.state.products.yaptake.revision, 2);
  assert.equal(updated.state.products.yaptake.runtimeVersion, first.state.products.yaptake.runtimeVersion);
  assert.notEqual(updated.state.products.yaptake.packageFingerprint, first.state.products.yaptake.packageFingerprint);
  assert.equal(JSON.parse(renderer(updated.state, updated.bundles, portfolio)['plugins/vaporcut/plugin.json']).version, '0.1.1');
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
test('withdrawn DAWN and retired Sponge and OH packages cannot be admitted, generated or published again', async () => {
  const dawnFacts = catalogPortfolio.projects.find((p) => p.id === 'dawn');
  assert.doesNotThrow(() => validatePortfolio({ ...portfolio, projects: [...portfolio.projects, dawnFacts] }));
  assert.throws(() => validatePortfolio({ ...portfolio, projects: [...portfolio.projects, { id: 'sponge', name: 'Sponge', url: 'https://sponge.computer', short: 'Save web articles.', icon: '/products/sponge/icon.png' }] }));
  assert.throws(() => validatePortfolio({ ...portfolio, projects: [...portfolio.projects, { id: 'oh', name: 'OHputer', url: 'https://ohputer.com', short: 'Run coding agents.', icon: '/products/oh/icon.png' }] }));
  const history = JSON.parse(await readFile(new URL('../publication-ledger.json', import.meta.url), 'utf8'));
  for (const id of ['dawn', 'sponge', 'oh']) {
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
  const fetchImpl = async (url) => url.endsWith('/integrations/vaporcut.json') ? json(next) : url.endsWith('/docs/agents') ? new Response(`${b.manifest.product.name} agent guide`) : url.endsWith('/release.json') ? json(release) : new Response(feed);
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
  assert.equal(output['skills/vaporcut/SKILL.md'], output['plugins/vaporcut/skills/vaporcut/SKILL.md']);
  assert(output['plugins/vaporcut/README.md'].startsWith(first.bundles.yaptake.files['README.md'].trimEnd()));
  assert(output['plugins/vaporcut/README.md'].includes('/plugin install vaporcut --marketplace hraness/product-skills'));
  const portable = JSON.parse(output['plugins/vaporcut/plugin.json']);
  assert.equal(portable.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.equal(portable.extensions['com.openai'].requires_local_executor, true);
  const marketplace = JSON.parse(output['.agents/plugins/marketplace.json']);
  assert.equal(marketplace.plugins[0].source.path, './plugins/vaporcut');
  for (const client of ['claude', 'cursor', 'codex']) assert.equal(JSON.parse(output[`plugins/vaporcut/.${client}-plugin/plugin.json`]).skills, './skills/');
  assert.deepEqual(JSON.parse(output['plugins/vaporcut/mcp.json']).mcpServers.vaporcut, { type: 'stdio', command: 'vaporcut', args: ['mcp'] });
  const next = bundle('yaptake', 2); const updated = await reconcile({ portfolio, state: first.state, bundles: first.bundles, selected: ['yaptake'], ...server(next) });
  assert.equal(JSON.parse(render(updated.state, updated.bundles, portfolio)['plugins/vaporcut/plugin.json']).version, '0.1.1');
  const noMcp = bundle('textmock'); delete noMcp.manifest.mcp; assert.doesNotThrow(() => validateBundle(noMcp, 'textmock'));
});
test('ZIP artifacts are deterministic, independent of file insertion order and reject escapes', async (t) => {
  assert.deepEqual(zip({ 'b.txt': 'second', 'a.txt': 'first' }), zip({ 'a.txt': 'first', 'b.txt': 'second' }));
  assert.equal(digest(zip({ 'README.md': 'An original archive fixture.\\n' })), 'd6de2a316fe6179f155c99766d3210d2f2e34745f56c6ace4603d9e00fe7e959');
  assert.throws(() => zip({ '../secret': 'no' }));
  const first = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const output = render(first.state, first.bundles, portfolio);
  const plan = packages(first.state, output);
  assert.equal(digest(plan.artifacts['vaporcut-0.1.0.zip']), plan.products[0].sha256);
  assert.equal(digest(plan.artifacts['vaporcut-0.1.0.mcpb']), plan.products[0].mcpb.sha256); assert.equal(plan.products[0].mcpb.file, 'vaporcut-0.1.0.mcpb');
  assert.equal(plan.artifacts.SHA256SUMS.toString(), `${plan.products[0].sha256}  vaporcut-0.1.0.zip\n${plan.products[0].mcpb.sha256}  vaporcut-0.1.0.mcpb\n`);
  assert.ok(plan.artifacts['vaporcut-0.1.0.zip'].includes(Buffer.from('.claude-plugin/plugin.json')));
  const helper = packages(first.state, output, { toolkitHash: 'a'.repeat(64) });
  assert.notEqual(helper.tag, plan.tag); assert.deepEqual(helper.products, plan.products);
  const root = await mkdtemp(join(tmpdir(), 'rendered-check-')); const outside = await mkdtemp(join(tmpdir(), 'rendered-outside-'));
  t.after(() => rm(root, { recursive: true, force: true })); t.after(() => rm(outside, { recursive: true, force: true }));
  await writeRendered(root, output); await checkRendered(root, output);
  const unknown = join(root, 'plugins/vaporcut/unreviewed.mjs'); await writeFile(unknown, '// Unreviewed fixture.\n');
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
    const name = JSON.parse(await readFile(new URL(`../bundles/${id}.json`, import.meta.url), 'utf8')).manifest.product.id;
    const manifest = JSON.parse(await readFile(new URL(`../plugins/${name}/.claude-plugin/plugin.json`, import.meta.url), 'utf8'));
    for (const key of ['privacyPolicyUrl', 'supportUrl', 'termsOfServiceUrl']) assert.equal(manifest[key], links[key]);
  }
});


test('the Mac app moves once while command, guide, installer and signed archive remain paired', () => {
  const prior = 'https://yaptake.com', next = 'https://vaporcut.com';
  assert.deepEqual(productOrigins('yaptake'), [next, prior]);
  assert.equal(canonicalUrl('yaptake', `${prior}/docs/agents#cli`), `${next}/docs/agents#cli`);
  for (const [site, command, name] of [[prior, 'yaptake', 'Yaptake'], [next, 'vaporcut', 'VaporCut']]) {
    const b = bundle('yaptake', 1, command);
    const { product, runtime, mcp } = b.manifest;
    Object.assign(product, { name: `${name} Studio`, url: site, agentGuideUrl: `${site}/docs/agents` });
    runtime.install.url = site;
    runtime.command = mcp.command = command;
    assert.doesNotThrow(() => validateBundle(b, 'yaptake'));
    const { release, feed } = app(b);
    const original = release.release.url;
    const other = original.replace(site, site === next ? prior : next);
    release.release.url = other;
    assert.throws(() => verifyApp(b, release, feed.replace(original, other)), /origins differ/);
    const url = `${site}/downloads/${release.release.sha256}/${name}-${runtime.version}.zip`;
    assert.equal(original, url);
    release.release.url = original;
    assert.doesNotThrow(() => verifyApp(b, release, feed));
    for (const bad of [url.replace(name, 'WrongApp'), url.replace(runtime.version, '0.0.1'), url.replace(site, next + '.example.com')]) {
      release.release.url = bad;
      assert.throws(() => verifyApp(b, release, feed.replace(original, bad)));
    }
    runtime.install.url = site === next ? prior : next;
    assert.throws(() => validateBundle(b, 'yaptake'));
    runtime.install.url = site;
    mcp.command = command === 'yaptake' ? 'vaporcut' : 'yaptake';
    assert.throws(() => validateBundle(b, 'yaptake'));
    runtime.command = mcp.command;
    assert.throws(() => validateBundle(b, 'yaptake'));
  }
});

test('each package name belongs to one product and a new name is served only from its current address', () => {
  const names = Object.values(PACKAGE_NAMES).flat(); assert.equal(new Set(names).size, names.length);
  assert.deepEqual(Object.keys(PACKAGE_NAMES).sort(), Object.keys(PRODUCTS).sort());
  assert.equal(packageProduct('vaporcut'), 'yaptake'); assert.equal(packageProduct('yaptake'), 'yaptake');
  for (const other of ['yapwing', 'dawn', 'sponge', 'constructor', '', undefined]) assert.equal(packageProduct(other), null);
  assert.deepEqual(earlierNames('vaporcut'), ['yaptake']); assert.deepEqual(earlierNames('yaptake'), []); assert.deepEqual(earlierNames('textmock'), []);
  // A package admitted before the rename stays valid on either address.
  for (const url of productOrigins('yaptake')) {
    const b = bundle('yaptake', 1, 'yaptake'); const command = url === PRODUCTS.yaptake.url ? 'vaporcut' : 'yaptake';
    Object.assign(b.manifest.product, { url, agentGuideUrl: `${url}/docs/agents` }); b.manifest.runtime.install.url = url; b.manifest.runtime.command = b.manifest.mcp.command = command;
    assert.doesNotThrow(() => validateBundle(b, 'yaptake'));
    b.manifest.product.id = 'vaporcut'; b.files['skills/vaporcut/SKILL.md'] = b.files['skills/yaptake/SKILL.md'].replace('name: yaptake', 'name: vaporcut'); delete b.files['skills/yaptake/SKILL.md'];
    if (command === 'vaporcut') assert.doesNotThrow(() => validateBundle(b, 'yaptake')); else assert.throws(() => validateBundle(b, 'yaptake'), /identity mismatch/);
  }
  for (const [id, name] of [['yaptake', 'textmock'], ['textmock', 'vaporcut'], ['yaptake', 'yapwing']]) assert.throws(() => validateBundle(bundle(id, 1, name), id), /identity mismatch/);
  const mixed = bundle(); mixed.files['skills/yaptake/SKILL.md'] = mixed.files['skills/vaporcut/SKILL.md']; assert.throws(() => validateBundle(mixed, 'yaptake'));
  const stale = bundle(); stale.files['skills/vaporcut/SKILL.md'] = stale.files['skills/vaporcut/SKILL.md'].replace('name: vaporcut', 'name: yaptake'); assert.throws(() => validateBundle(stale, 'yaptake'), /frontmatter/);
});

// A catalog admitted before the rename: the same app, with every package path under the earlier name.
async function beforeRename() {
  const current = await reconcile({ portfolio, state: empty(), bundles: {}, selected: ['yaptake'], ...server() });
  const bundles = { yaptake: bundle('yaptake', 1, 'yaptake') }; const state = structuredClone(current.state); const entry = state.products.yaptake;
  entry.contentHash = digest(canonicalJSON(bundles.yaptake)); entry.etag = '"earlier-source"';
  entry.packageFingerprint = renderedPackageFingerprint('yaptake', entry, bundles.yaptake, portfolio);
  return { state, bundles };
}
const canonicalJSON = (value) => JSON.stringify(value, (_key, entry) => entry !== null && typeof entry === 'object' && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : 1)) : entry);

test('a renamed package replaces its earlier folders and keeps its product record and version line', async (t) => {
  const { state, bundles } = await beforeRename(); const before = render(state, bundles, portfolio);
  assert.doesNotThrow(() => checkPackageFingerprints(state, bundles, portfolio));
  assert.equal(before['plugins/yaptake/README.md'].includes('## Move from'), false); assert.equal(Object.hasOwn(JSON.parse(before['.claude-plugin/marketplace.json']), 'renames'), false);
  const s = server(); const moved = await reconcile({ portfolio, state, bundles, selected: ['yaptake'], ...s });
  assert.deepEqual(moved.outcomes, [{ id: 'yaptake', status: 'updated' }]);
  // An ETag saved from the earlier address says nothing about the new one.
  assert.equal(s.calls[0].url, 'https://vaporcut.com/integrations/vaporcut.json'); assert.equal(Object.hasOwn(s.calls[0].options.headers, 'if-none-match'), false);
  assert.deepEqual(Object.keys(moved.state.products), ['yaptake']); assert.equal(moved.state.products.yaptake.revision, state.products.yaptake.revision + 1);

  const after = render(moved.state, moved.bundles, portfolio);
  assert.deepEqual(Object.keys(after).filter((path) => path.includes('yaptake')), []);
  assert.deepEqual(Object.keys(before).filter((path) => path.includes('yaptake')).map((path) => path.replaceAll('yaptake', 'vaporcut')).sort(), Object.keys(after).filter((path) => path.includes('vaporcut')).sort());
  const market = JSON.parse(after['.claude-plugin/marketplace.json']);
  assert.deepEqual(market.renames, { yaptake: 'vaporcut' }); assert.deepEqual(market.plugins.map(({ name, source, version }) => ({ name, source, version })), [{ name: 'vaporcut', source: './plugins/vaporcut', version: '0.1.1' }]);
  for (const path of ['.agents/plugins/marketplace.json', '.cursor-plugin/marketplace.json']) { const other = JSON.parse(after[path]); assert.equal(other.plugins[0].name, 'vaporcut'); assert.equal(Object.hasOwn(other, 'renames'), false); }
  for (const command of ['/plugin marketplace update hraness-products', 'codex plugin marketplace upgrade hraness-products', 'codex plugin remove yaptake@hraness-products', 'codex plugin add vaporcut@hraness-products', 'npx skills remove yaptake', 'npx skills add hraness/product-skills --skill vaporcut']) assert(after['plugins/vaporcut/README.md'].includes(command), command);
  assert.equal(JSON.parse(after['catalog/store-status.json']).products.yaptake.version, '0.1.1');
  const plan = packages(moved.state, after); assert.deepEqual(plan.products.map(({ id, file, mcpb }) => [id, file, mcpb.file]), [['yaptake', 'vaporcut-0.1.1.zip', 'vaporcut-0.1.1.mcpb']]);

  const root = await mkdtemp(join(tmpdir(), 'renamed-package-')); t.after(() => rm(root, { recursive: true, force: true }));
  await writeRendered(root, before); await checkRendered(root, before);
  await writeRendered(root, after, before); await checkRendered(root, after);
  for (const folder of ['plugins', 'skills', 'directory/claude', 'mcpb']) assert.deepEqual(await readdir(join(root, folder)), ['vaporcut'], folder);

  const again = server(); const settled = await reconcile({ portfolio, state: moved.state, bundles: moved.bundles, selected: ['yaptake'], ...again });
  assert.equal(settled.changed, false); assert.equal(again.calls[0].options.headers['if-none-match'], '"source-1"');
});
test('the skills.sh status follows the page of the current package name', async () => {
  const { state, bundles } = await beforeRename(); const moved = await reconcile({ portfolio, state, bundles, selected: ['yaptake'], ...server() });
  const status = (observations, from = moved) => { const row = JSON.parse(render(from.state, from.bundles, portfolio, undefined, { ...initialDirectoryObservations(), observations: [textmock, ...observations] })['catalog/store-status.json']).products.yaptake; return [row.skillsSh, row.skillsShFirstVerifiedAt]; };
  const textmock = { product: 'textmock', url: directoryUrl('textmock'), firstVerifiedAt: '2026-11-14T00:00:00.000Z', sourceSkillHash: 'a'.repeat(64) };
  const row = (name, from, firstVerifiedAt) => { const prefix = `skills/${name}/`; const files = Object.fromEntries(Object.entries(render(from.state, from.bundles, portfolio)).filter(([path]) => path.startsWith(prefix)).map(([path, bytes]) => [path.slice(prefix.length), bytes])); return { product: 'yaptake', url: directoryUrl(name), firstVerifiedAt, sourceSkillHash: sourceSkillIdentity(name, files).sourceSkillHash }; };
  const earlier = row('yaptake', { state, bundles }, '2026-11-14T00:00:00.000Z'); const current = row('vaporcut', moved, '2026-12-01T00:00:00.000Z');
  assert.deepEqual(status([earlier], { state, bundles }), ['listed', earlier.firstVerifiedAt]);
  // The page of the earlier name says nothing about the renamed skill.
  assert.deepEqual(status([earlier]), ['listing_verification_required', null]);
  assert.deepEqual(status([earlier, current]), ['listed', current.firstVerifiedAt]);
});
test('a package keeps its earlier name until the renamed source qualifies, and never goes back', async () => {
  const { state, bundles } = await beforeRename();
  const missing = async () => new Response('', { status: 404 }); const unchanged = async () => new Response(null, { status: 304 });
  const earlier = server(bundles.yaptake); const mismatched = server(bundle(), { mismatched: true });
  for (const fetchImpl of [missing, unchanged, earlier.fetchImpl, mismatched.fetchImpl]) {
    const result = await reconcile({ portfolio, state, bundles, selected: ['yaptake'], fetchImpl });
    assert.equal(result.outcomes[0].status, 'pending'); assert.deepEqual(result.state, state); assert.deepEqual(result.bundles, bundles);
  }
  assert.doesNotThrow(() => checkPackageFingerprints(state, bundles, portfolio));
  const moved = await reconcile({ portfolio, state, bundles, selected: ['yaptake'], ...server() });
  const back = await reconcile({ portfolio, state: moved.state, bundles: moved.bundles, selected: ['yaptake'], ...server(bundles.yaptake) });
  assert.equal(back.outcomes[0].status, 'pending'); assert.deepEqual(back.state, moved.state); assert.deepEqual(back.bundles, moved.bundles);
});
