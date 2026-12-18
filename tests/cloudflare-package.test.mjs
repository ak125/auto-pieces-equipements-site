import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildCloudflarePackage, checkIndexingRules, controlFiles, expectedRewrites, readRules } from '../scripts/cloudflare-package.mjs';
import { expectedMime, notFoundPaths, previewBaseUrl } from '../scripts/cloudflare-recette.mjs';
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

/** @param {string} file */
async function readJsonc(file) {
  const text = await readFile(path.join(repository, file), 'utf8');
  return JSON.parse(text.split('\n').filter(line => !line.trim().startsWith('//')).join('\n'));
}

test('preview config differs from the local prototype only by name, workers.dev and package', async () => {
  const production = await readJsonc('cloudflare/wrangler.jsonc');
  const preview = await readJsonc('cloudflare/wrangler.previsualisation.jsonc');
  assert.equal(preview.name, 'ape-previsualisation-statique');
  assert.equal(preview.workers_dev, true);
  assert.deepEqual(preview.assets, { ...production.assets, directory: '../dist-cloudflare-previsualisation' });
  const strip = (/** @type {Record<string, unknown>} */ config) => {
    const { name, workers_dev, assets, ...rest } = config;
    return rest;
  };
  assert.deepEqual(strip(preview), strip(production));
});

test('preview control files keep the production rewrites and add a global noindex', async () => {
  const previewDirectory = path.join(repository, 'cloudflare/controle-previsualisation');
  assert.equal(await readFile(path.join(previewDirectory, '_redirects'), 'utf8'), await readFile(path.join(controlDirectory, '_redirects'), 'utf8'));
  assert.deepEqual(readRules(await readFile(path.join(previewDirectory, '_headers'), 'utf8')),
    ['/*', 'X-Robots-Tag: noindex', '/CNAME', 'Content-Type: application/octet-stream']);
});

test('noindex guard: required on the preview package, refused on the production package', async (t) => {
  assert.throws(() => checkIndexingRules('/*\n  X-Robots-Tag: noindex\n', 'production'), /interdit dans le paquet de production/);
  assert.throws(() => checkIndexingRules('/CNAME\n  Content-Type: application/octet-stream\n', 'previsualisation'), /exige une seule règle/);
  assert.throws(() => checkIndexingRules('/index.html\n  X-Robots-Tag: noindex\n', 'previsualisation'), /exige une seule règle/);
  assert.doesNotThrow(() => checkIndexingRules('/*\n  X-Robots-Tag: noindex\n', 'previsualisation'));
  const { dist, control, output } = await fixture(t);
  await writeFile(path.join(control, '_headers'), '/*\n  X-Robots-Tag: noindex\n');
  await assert.rejects(buildCloudflarePackage({ distDirectory: dist, controlDirectory: control, outputDirectory: output, files }), /production/);
  const report = await buildCloudflarePackage({ distDirectory: dist, controlDirectory: control, outputDirectory: output, files, mode: 'previsualisation' });
  assert.equal(report.files, files.length);
});

test('remote acceptance only targets an HTTPS workers.dev preview, never the store domain', () => {
  assert.equal(previewBaseUrl('https://ape-previsualisation-statique.exemple.workers.dev/'), 'https://ape-previsualisation-statique.exemple.workers.dev/');
  for (const url of ['https://auto-pieces-equipements.fr/', 'http://ape.exemple.workers.dev/', 'https://ape.exemple.workers.dev/page',
    'https://ape.exemple.workers.dev/?x=1', 'https://workers.dev.exemple.fr/']) {
    assert.throws(() => previewBaseUrl(url), /URL de prévisualisation refusée/, url);
  }
});
