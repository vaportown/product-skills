import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendPublications, checkLedgerAppendOnly, main, MCP_REGISTRY, mcpRegistryPublicationId, mcpRegistryPublicationUrl, validateLedger } from '../scripts/distribution.mjs';
import { bundlePublication, observeMcpRegistry, registryContentHash } from '../scripts/mcp-registry.mjs';
import { mergePendingPublications } from '../scripts/refresh.mjs';

const now = () => Date.parse('2026-11-15T20:00:00Z');
const empty = () => ({ schemaVersion: 1, publications: [] });
const json = (value, init) => new Response(JSON.stringify(value), init);
const tagFor = (value) => `integrations-${value.replaceAll('.', '').padEnd(16, '0').slice(0, 16)}`;
const sha = 'a'.repeat(64);
function release(value = '0.1.3', tag = tagFor(value)) {
  const file = `yaptake-${value}.mcpb`;
  return { tag_name: tag, draft: false, prerelease: false, immutable: true, html_url: `https://github.com/hraness/product-skills/releases/tag/${tag}`, assets: [{ name: file, digest: `sha256:${sha}`, browser_download_url: `https://github.com/hraness/product-skills/releases/download/${tag}/${file}` }] };
}
function record(value = '0.1.3', description = 'Video editor for Mac.') {
  const tag = tagFor(value); const file = `yaptake-${value}.mcpb`;
  return { server: { $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json', name: MCP_REGISTRY.name, title: 'Yaptake', description, version: value, websiteUrl: 'https://yaptake.com/docs/agents', packages: [{ registryType: 'mcpb', identifier: `https://github.com/hraness/product-skills/releases/download/${tag}/${file}`, fileSha256: sha, transport: { type: 'stdio' } }] }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', statusChangedAt: '2026-11-14T20:00:00Z', publishedAt: '2026-11-14T20:00:00.123456Z', isLatest: true } } };
}
function server(records = [record()], { pages = null, exact = new Map(), releases = new Map(), fail = null } = {}) {
  const calls = []; const inventory = pages ?? [records];
  const fetchImpl = async (value, options) => {
    const url = new URL(value); calls.push({ url: value, options });
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error'); assert.equal(options.headers.authorization, undefined); assert.equal(options.headers.Authorization, undefined); assert.equal(options.body, undefined);
    if (fail?.(url)) return json({ message: 'Synthetic public dependency failure' }, { status: 503 });
    if (url.origin === MCP_REGISTRY.origin && url.pathname === '/v0.1/servers') {
      assert.equal(url.searchParams.get('search'), MCP_REGISTRY.name); assert.equal(url.searchParams.get('limit'), '100'); assert.equal(url.searchParams.get('include_deleted'), 'true');
      const page = url.searchParams.has('cursor') ? Number(url.searchParams.get('cursor').split(':')[1]) : 0;
      const rows = inventory[page] ?? [];
      return json({ servers: rows, metadata: { count: rows.length, ...(page + 1 < inventory.length ? { nextCursor: `page:${page + 1}` } : {}) } });
    }
    if (url.origin === MCP_REGISTRY.origin) {
      const version = url.pathname.split('/').at(-1);
      assert.equal(url.searchParams.get('include_deleted'), 'true');
      const found = exact.get(version) ?? records.find((entry) => entry.server.version === version);
      return found ? json(found) : json({}, { status: 404 });
    }
    if (url.origin === 'https://api.github.com') {
      const tag = url.pathname.split('/').at(-1);
      const found = records.find((entry) => tagFor(entry.server.version) === tag);
      return json(releases.get(tag) ?? release(found?.server.version ?? '0.1.3', tag));
    }
    throw new Error('Unexpected public observation destination');
  };
  return { fetchImpl, calls, now };
}

test('actual registry records use the exact bundle version, declared transport and canonical hash', () => {
  const actual = record(); const entry = bundlePublication(actual, release(), { now });
  assert.equal(entry.id, 'yaptake-mcp-registry-0-1-3'); assert.equal(entry.channel, 'mcp-registry'); assert.equal(entry.publishedAt, '2026-11-14T20:00:00.123Z');
  assert.equal(entry.url, mcpRegistryPublicationUrl('0.1.3')); assert.match(entry.contentHash, /^[a-f0-9]{64}$/);
  const later = bundlePublication(record('8.9.10'), release('8.9.10'), { now }); assert.equal(later.version, '8.9.10');
  const reordered = structuredClone(actual); reordered.server = Object.fromEntries(Object.entries(reordered.server).reverse()); reordered.server.packages[0] = Object.fromEntries(Object.entries(reordered.server.packages[0]).reverse());
  assert.deepEqual(bundlePublication(reordered, release(), { now }), entry);
  assert.notEqual(registryContentHash(record('0.1.3', 'Updated summary.').server), entry.contentHash);
});

test('registry ledger IDs and URLs have one fixed product, server and version', () => {
  const entry = bundlePublication(record(), release(), { now }); assert.doesNotThrow(() => validateLedger({ schemaVersion: 1, publications: [entry] }));
  for (const change of [{ product: 'dawn' }, { product: 'sponge' }, { id: `${entry.id}-another` }, { version: '0.1.4' }, { url: `${entry.url}?include_deleted=true` }, { url: `${entry.url}#listing` }, { url: entry.url.replace('%2F', '%252F') }, { url: entry.url.replace('io.github.hraness%2Fyaptake', 'io.github.someone%2Fyaptake') }, { channel: 'registry-submitted' }, { status: 'planned' }]) assert.throws(() => validateLedger({ schemaVersion: 1, publications: [{ ...entry, ...change }] }));
  const archivedSponge = { id: 'sponge-mcp-registry-0-41-1', product: 'sponge', channel: 'mcp-registry', publishedAt: '2026-11-14T23:26:02.742Z', url: 'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.hraness%2Fsponge/versions/0.41.1', version: '0.41.1', contentHash: sha };
  assert.doesNotThrow(() => validateLedger({ schemaVersion: 1, publications: [archivedSponge] }));
  for (const change of [{ id: 'sponge-mcp-registry-0-41-2' }, { url: archivedSponge.url.replace('io.github.hraness%2Fsponge', 'io.github.someone%2Fsponge') }]) assert.throws(() => validateLedger({ schemaVersion: 1, publications: [{ ...archivedSponge, ...change }] }));
  assert.throws(() => mcpRegistryPublicationId('latest')); assert.throws(() => mcpRegistryPublicationUrl('0.41.1-beta'));
  assert.throws(() => mcpRegistryPublicationId('0.41.1', 'sponge')); assert.throws(() => mcpRegistryPublicationUrl('0.41.1', 'sponge'));
});

test('a complete public observation appends once and survives later mutable registry metadata', async () => {
  const current = server(); const result = await observeMcpRegistry(empty(), current);
  assert.equal(result.ledger.publications.length, 1); assert.equal(result.report.outcomes[0].status, 'recorded'); assert.equal(current.calls.length, 3);
  assert.doesNotThrow(() => checkLedgerAppendOnly(empty(), result.ledger));
  const changed = record(); changed._meta['io.modelcontextprotocol.registry/official'].isLatest = false; changed._meta['io.modelcontextprotocol.registry/official'].updatedAt = '2026-11-15T19:00:00Z';
  const repeated = server([changed]); const again = await observeMcpRegistry(result.ledger, repeated);
  assert.deepEqual(again.ledger, result.ledger); assert.equal(again.report.outcomes[0].status, 'unchanged'); assert.equal(repeated.calls.length, 1);
});

test('absent, deprecated and deleted listings create no publication and preserve earlier history', async () => {
  const initial = await observeMcpRegistry(empty(), server([])); assert.equal(initial.report.status, 'not_listed'); assert.deepEqual(initial.ledger, empty());
  for (const status of ['deprecated', 'deleted']) {
    const inactive = record(); inactive._meta['io.modelcontextprotocol.registry/official'].status = status;
    const current = server([inactive]); const none = await observeMcpRegistry(empty(), current); assert.deepEqual(none.ledger, empty()); assert.equal(current.calls.length, 1);
    const previous = appendPublications(empty(), [bundlePublication(record(), release(), { now })]);
    assert.deepEqual((await observeMcpRegistry(previous, server([inactive]))).ledger, previous);
  }
});

test('divergent bundle, transport, guide, schema and publication times cannot enter the ledger', () => {
  for (const change of [
    (entry) => { entry.server.packages[0].identifier = 'https://github.com/someone/product-skills/releases/download/integrations-0130000000000000/yaptake-0.1.3.mcpb'; },
    (entry) => { entry.server.packages[0].transport = { type: 'streamable-http', url: 'https://elsewhere.test' }; },
    (entry) => { entry.server.websiteUrl = 'https://yaptake.com/docs/another-guide'; },
    (entry) => { entry.server.repository = { url: 'https://github.com/hraness/yaptake' }; },
    (entry) => { entry.server.$schema = 'https://elsewhere.test/schema'; },
    (entry) => { entry._meta['io.modelcontextprotocol.registry/official'].publishedAt = '2099-01-01T00:00:00Z'; },
    (entry) => { entry._meta['io.modelcontextprotocol.registry/official'].publishedAt = '2026-02-31T00:00:00Z'; },
    (entry) => { entry._meta['io.modelcontextprotocol.registry/official'].statusChangedAt = {}; },
  ]) { const changed = record(); change(changed); assert.throws(() => bundlePublication(changed, release(), { now })); }
});

test('pagination is complete before publication, bounded and independent of neighboring names', async () => {
  const older = record('0.1.3'), newer = record('0.2.0'); const neighbor = record(); neighbor.server.name = 'io.github.hraness/yaptake-example';
  const current = server([older, newer], { pages: [[neighbor, newer], [older]] }); const result = await observeMcpRegistry(empty(), current);
  assert.deepEqual(result.ledger.publications.map((entry) => entry.version), ['0.1.3', '0.2.0']); assert.equal(result.report.pages, 2);
  assert.equal(current.calls.slice(0, 2).every((call) => new URL(call.url).pathname === '/v0.1/servers'), true);
  await assert.rejects(observeMcpRegistry(empty(), server([older], { pages: [[older], [older]] })), /Duplicate/);
  let calls = 0;
  await assert.rejects(observeMcpRegistry(empty(), { now, fetchImpl: async () => { calls++; return json({ servers: [], metadata: { count: 0, nextCursor: `page:${calls}` } }); } }), /read bound/); assert.equal(calls, 20);
  await assert.rejects(observeMcpRegistry(empty(), { now, fetchImpl: async () => json({ servers: [], metadata: { count: 0, nextCursor: 'repeated' } }) }), /repeated/);
});

test('dependency failures, redirect responses, incomplete inventories and malformed JSON preserve the input ledger', async () => {
  const previous = appendPublications(empty(), [bundlePublication(record('0.1.2'), release('0.1.2'), { now })]); const saved = structuredClone(previous);
  for (const target of ['registry.modelcontextprotocol.io', 'api.github.com']) {
    const current = server([record()], { fail: (url) => url.hostname === target }); await assert.rejects(observeMcpRegistry(previous, current), /503/); assert.deepEqual(previous, saved);
  }
  for (const response of [() => json({}, { status: 302, headers: { location: 'https://elsewhere.test' } }), () => new Response('{"servers":[],"servers":[],"metadata":{"count":0}}'), () => json({ servers: [], metadata: { count: 1 } }), () => new Response('x'.repeat(512 * 1024 + 1))]) {
    await assert.rejects(observeMcpRegistry(previous, { now, fetchImpl: async () => response() })); assert.deepEqual(previous, saved);
  }
});

test('registry identity and timestamps cannot overwrite a committed or pending publication', async () => {
  const entry = bundlePublication(record(), release(), { now });
  for (const changed of [{ ...entry, contentHash: 'f'.repeat(64) }, { ...entry, publishedAt: '2026-11-14T19:00:00.000Z' }]) {
    const previous = appendPublications(empty(), [changed]); await assert.rejects(observeMcpRegistry(previous, server()), /overwritten/);
    assert.throws(() => mergePendingPublications(previous, { schemaVersion: 1, publications: [entry] }, empty()), /artifact identity|changed or removed/);
  }
  const changed = record('0.1.3', 'A changed public registry description.');
  await assert.rejects(observeMcpRegistry(empty(), server([record()], { exact: new Map([['0.1.3', changed]]) })), /overwritten/);
});

test('the collection command persists actual publications with zero admitted plugins and preserves them on failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'public-registry-ledger-')); const previousFetch = globalThis.fetch;
  try {
    await mkdir(join(root, 'catalog'));
    await writeFile(join(root, 'catalog/admitted.json'), JSON.stringify({ schemaVersion: 1, products: {} }));
    await writeFile(join(root, 'catalog/portfolio.json'), await readFile(new URL('../catalog/portfolio.json', import.meta.url)));
    await writeFile(join(root, 'catalog/directory-observations.json'), JSON.stringify({ schemaVersion: 1, scope: 'listing-presence', observations: [] }));
    await writeFile(join(root, 'publication-ledger.json'), `${JSON.stringify(empty(), null, 2)}\n`);
    globalThis.fetch = server().fetchImpl; await main(['record-registry'], root);
    const recorded = await readFile(join(root, 'publication-ledger.json'), 'utf8');
    assert.equal(JSON.parse(recorded).publications.length, 1);
    const generated = await readFile(join(root, 'README.md'), 'utf8');
    globalThis.fetch = async () => json({}, { status: 503 }); await assert.rejects(main(['record-registry'], root), /503/);
    assert.equal(await readFile(join(root, 'publication-ledger.json'), 'utf8'), recorded);
    assert.equal(await readFile(join(root, 'README.md'), 'utf8'), generated);
    assert.equal(JSON.parse(await readFile(join(root, 'dist/registry-observation.json'), 'utf8')).status, 'pending');
  } finally { globalThis.fetch = previousFetch; await rm(root, { recursive: true, force: true }); }
});
