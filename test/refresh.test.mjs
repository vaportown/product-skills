import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_BOT } from '../scripts/authority.mjs';
import { captureGenerated, mergePendingPublications, refreshGeneratedPull } from '../scripts/refresh.mjs';
import { originalIcon } from './fixtures/listing-icon.mjs';

const main = 'a'.repeat(40); const head = 'b'.repeat(40); const tree = 'c'.repeat(40); const mainTree = 'd'.repeat(40); const nextTree = 'e'.repeat(40); const nextHead = 'f'.repeat(40);
const blob = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const selected = 'plugins/yaptake/README.md'; const before = Buffer.from('Earlier generated instructions.\n'); const after = Buffer.from('Current generated instructions.\n');
function server({ current = head, conflict = false, matchesMain = false, selectedPath = selected, oldMode = '100644', oldBytes = before } = {}) {
  let actual = current; const writes = [];
  const read = async (path) => {
    if (path.endsWith('/git/ref/heads/main')) return { object: { sha: main } };
    if (path.includes('/git/ref/heads/automation/')) return { object: { sha: actual } };
    if (path.endsWith(`/git/commits/${head}`)) return { tree: { sha: tree } };
    if (path.endsWith(`/git/commits/${main}`)) return { tree: { sha: mainTree } };
    if (path.includes('/git/trees/')) return { truncated: false, tree: [{ path: selectedPath, mode: oldMode, type: 'blob', sha: blob(oldBytes) }, { path: 'unrelated.txt', mode: '100644', type: 'blob', sha: '1'.repeat(40) }] };
    throw new Error(`Unexpected generated-update read ${path}`);
  };
  const write = async (method, path, body) => {
    writes.push({ method, path, body });
    if (path.endsWith('/git/blobs')) return { sha: blob(Buffer.from(body.content, 'base64')) };
    if (path.endsWith('/git/trees')) return { sha: matchesMain ? mainTree : nextTree };
    if (path.endsWith('/git/commits')) return { sha: nextHead };
    if (path.includes('/git/refs/heads/')) { if (conflict) throw new Error('Non-forced concurrent ref update refused'); actual = body.sha; return { object: { sha: actual } }; }
    throw new Error('Unexpected generated-update mutation');
  };
  return { kind: 'products', branch: 'automation/products-1-1', sourceBase: main, head, desired: { [selectedPath]: after }, bot: { login: APP_BOT, id: 12345 }, read, write, writes };
}
test('conditional generated refresh rejects executable tree entries', async () => {
  const unrelated = server({ oldMode: '100755' }); await assert.rejects(refreshGeneratedPull(unrelated), /unexpected tree/); assert.equal(unrelated.writes.length, 0);
});
test('an open proposal with an older failed generated head receives only the latest desired files', async () => {
  const current = server(); const result = await refreshGeneratedPull(current);
  assert.equal(result.changed, true); assert.equal(result.head, nextHead);
  const treeWrite = current.writes.find((entry) => entry.path.endsWith('/git/trees'));
  assert.equal(treeWrite.body.base_tree, tree); assert.deepEqual(treeWrite.body.tree.map((entry) => entry.path), [selected]);
  assert.deepEqual(current.writes.find((entry) => entry.path.endsWith('/git/commits')).body.parents, [head]);
  assert.deepEqual(current.writes.at(-1).body, { sha: nextHead, force: false });
  const unchanged = server(); unchanged.desired[selected] = before;
  assert.equal((await refreshGeneratedPull(unchanged)).changed, false); assert.equal(unchanged.writes.length, 0);
});
test('generated refresh refuses concurrent heads and retains proposals whose conditional update fails', async () => {
  const changed = server({ current: nextHead }); await assert.rejects(refreshGeneratedPull(changed)); assert.equal(changed.writes.length, 0);
  const conflict = server({ conflict: true }); await assert.rejects(refreshGeneratedPull(conflict)); assert.equal(conflict.writes.at(-1).body.force, false);
  const obsolete = server({ matchesMain: true }); assert.equal((await refreshGeneratedPull(obsolete)).matchesMain, true); assert.ok(!obsolete.writes.some((entry) => entry.path.endsWith('/git/commits')));
});
test('pending publication refresh keeps the first verified timestamp while preserving committed entries', () => {
  const entry = (id, version = '0.1.0') => ({ id, product: 'yaptake', channel: 'github', version, contentHash: 'a'.repeat(64), publishedAt: '2026-11-14T18:00:00.000Z', url: 'https://github.com/hraness/product-skills/releases/tag/integrations-aabbccddeeff0011' });
  const baseline = { schemaVersion: 1, publications: [entry('committed')] };
  const pending = { schemaVersion: 1, publications: [...baseline.publications, entry('pending')] };
  const repeated = { ...entry('pending'), publishedAt: '2026-11-14T19:00:00.000Z', url: 'https://github.com/hraness/product-skills/releases/tag/integrations-1122334455667788' };
  const desired = { schemaVersion: 1, publications: [...baseline.publications, repeated, entry('newer', '0.1.1')] };
  const merged = mergePendingPublications(pending, desired, baseline);
  assert.deepEqual(merged.publications.find((item) => item.id === 'pending'), pending.publications[1]); assert.equal(merged.publications.length, 3);
  assert.throws(() => mergePendingPublications(pending, { ...desired, publications: [{ ...repeated, version: '0.9.0' }] }, baseline));
  assert.throws(() => mergePendingPublications({ ...pending, publications: [{ ...baseline.publications[0], publishedAt: repeated.publishedAt }] }, desired, baseline));
});
test('desired file capture uses the closed path set and refuses symlink escapes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'generated-desired-')); const outside = await mkdtemp(join(tmpdir(), 'generated-outside-'));
  try {
    await mkdir(join(root, 'plugins/yaptake'), { recursive: true }); await writeFile(join(root, selected), after);
    const captured = await captureGenerated(root, 'products', [selected, 'plugins/yaptake/LICENSE']); assert.deepEqual(captured[selected], await readFile(join(root, selected))); assert.equal(captured['plugins/yaptake/LICENSE'], null);
    await assert.rejects(captureGenerated(root, 'products', ['scripts/private.mjs']));
    await rm(join(root, selected)); await symlink(join(outside, 'private.txt'), join(root, selected)); await assert.rejects(captureGenerated(root, 'products', [selected]));
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }); }
});

test('a validated public icon refresh keeps exact binary bytes and rejects invalid images before any API write', async () => {
  const path = 'plugins/yaptake/assets/icon.png'; const bytes = originalIcon({ marker: 71 });
  const current = server({ selectedPath: path, oldBytes: originalIcon() }); current.desired[path] = bytes;
  await refreshGeneratedPull(current);
  const blob = current.writes.find(entry => entry.path.endsWith('/git/blobs'));
  assert(Buffer.from(blob.body.content, 'base64').equals(bytes));
  assert.equal(current.writes.find(entry => entry.path.endsWith('/git/trees')).body.tree[0].mode, '100644');
  const invalid = server({ selectedPath: path }); invalid.desired[path] = Buffer.from('not a PNG');
  await assert.rejects(refreshGeneratedPull(invalid)); assert.equal(invalid.writes.length, 0);
});
