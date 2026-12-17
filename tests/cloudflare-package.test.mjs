import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildCloudflarePackage, controlFiles, expectedRewrites, readRules } from '../scripts/cloudflare-package.mjs';
import { expectedMime, notFoundPaths } from '../scripts/cloudflare-recette.mjs';
import { publicFiles } from '../scripts/site-config.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const controlDirectory = path.join(repository, 'cloudflare/controle');

/** Petit dist/ fictif : trois fichiers publics suffisent pour éprouver le paquet. */
const files = ['index.html', 'mentions-legales.html', 'assets/site.css'];

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'ape-cloudflare-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dist = path.join(directory, 'dist');
  const control = path.join(directory, 'controle');
  await cp(path.join(repository, 'index.html'), path.join(dist, 'index.html'), { recursive: true });
  await cp(path.join(repository, 'mentions-legales.html'), path.join(dist, 'mentions-legales.html'));
  await cp(path.join(repository, 'assets/site.css'), path.join(dist, 'assets/site.css'));
  await cp(controlDirectory, control, { recursive: true });
  await writeFile(path.join(control, '_redirects'), expectedRewrites(files).join('\n') + '\n');
  return { dist, control, output: path.join(directory, 'dist-cloudflare') };
}

test('versioned _redirects matches the rewrite contract exactly, without catch-all rule', async () => {
  const rules = readRules(await readFile(path.join(controlDirectory, '_redirects'), 'utf8'));
  assert.deepEqual(rules, expectedRewrites());
  assert.equal(rules.length, 1 + publicFiles.filter(file => file.endsWith('.html')).length);
  for (const rule of rules) {
    assert.match(rule, /^\/\S* \/\S+\.html 200$/);
    assert.doesNotMatch(rule, /[*:]/);
  }
});

test('versioned _headers only sets the CNAME type observed on GitHub Pages', async () => {
  const rules = readRules(await readFile(path.join(controlDirectory, '_headers'), 'utf8'));
  assert.deepEqual(rules, ['/CNAME', 'Content-Type: application/octet-stream']);
});

test('wrangler config stays static, local and without public exposure', async () => {
  const text = await readFile(path.join(repository, 'cloudflare/wrangler.jsonc'), 'utf8');
  const config = JSON.parse(text.split('\n').filter(line => !line.trim().startsWith('//')).join('\n'));
  assert.deepEqual(Object.keys(config).sort(), ['$schema', 'assets', 'compatibility_date', 'name', 'preview_urls', 'send_metrics', 'workers_dev']);
  assert.deepEqual(config.assets, { directory: '../dist-cloudflare', html_handling: 'none', not_found_handling: 'none' });
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.send_metrics, false);
  for (const key of ['main', 'routes', 'route', 'account_id', 'run_worker_first', 'kv_namespaces', 'd1_databases', 'r2_buckets']) {
    assert.equal(key in config, false, key);
  }
});

test('package copies the public list byte for byte and adds only control files', async (t) => {
  const { dist, control, output } = await fixture(t);
  const report = await buildCloudflarePackage({ distDirectory: dist, controlDirectory: control, outputDirectory: output, files });
  assert.equal(report.files, files.length);
  for (const file of files) assert.deepEqual(await readFile(path.join(output, file)), await readFile(path.join(dist, file)));
  for (const file of controlFiles) assert.deepEqual(await readFile(path.join(output, file)), await readFile(path.join(control, file)));
});

test('package refuses extra files in dist, missing files and drifted rewrite rules', async (t) => {
  const { dist, control, output } = await fixture(t);
  const options = { distDirectory: dist, controlDirectory: control, outputDirectory: output, files };
  await writeFile(path.join(dist, 'wrangler.jsonc'), '{}');
  await assert.rejects(buildCloudflarePackage(options), /hors liste publique : wrangler.jsonc/);
  await rm(path.join(dist, 'wrangler.jsonc'));
  await rm(path.join(dist, 'mentions-legales.html'));
  await assert.rejects(buildCloudflarePackage(options), /ENOENT/);
  await cp(path.join(repository, 'mentions-legales.html'), path.join(dist, 'mentions-legales.html'));
  const rules = path.join(control, '_redirects');
  const original = await readFile(rules, 'utf8');
  for (const drift of [original + '/* /index.html 200\n', original.replace('/ /index.html 200\n', ''), original.replace('/index /index.html 200', '/index /index.html 301')]) {
    await writeFile(rules, drift);
    await assert.rejects(buildCloudflarePackage(options), /_redirects : règles différentes/);
  }
});

test('local acceptance matrix covers every public file type and expected 404', () => {
  for (const file of publicFiles) assert.ok(expectedMime(file));
  assert.equal(expectedMime('CNAME'), 'application/octet-stream');
  assert.throws(() => expectedMime('archive.zip'), /type MIME attendu inconnu/);
  for (const route of ['/_redirects', '/_headers', '/wrangler.jsonc', '/package.json', '/batterie-voiture-les-pavillons-sous-bois/']) {
    assert.ok(notFoundPaths.includes(route), route);
  }
});
