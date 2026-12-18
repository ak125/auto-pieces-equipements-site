import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createManifest, deployedVersion, parseManifest, targets, verifyManifest } from '../scripts/cloudflare-manifest.mjs';
import { controlFiles } from '../scripts/cloudflare-package.mjs';
import { publicFiles } from '../scripts/site-config.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const commit = 'a'.repeat(40);
const workflow = await readFile(path.join(repository, '.github/workflows/cloudflare-previsualisation.yml'), 'utf8');

/** Racine fictive : configuration réelle de la cible et paquet au contenu inventé. */
async function fixture(/** @type {import('node:test').TestContext} */ t) {
  const root = await mkdtemp(path.join(tmpdir(), 'ape-manifest-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { config, packageDirectory } = targets.previsualisation;
  await mkdir(path.join(root, 'cloudflare'), { recursive: true });
  await cp(path.join(repository, config), path.join(root, config));
  for (const file of [...publicFiles, ...controlFiles]) {
    const destination = path.join(root, packageDirectory, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, `contenu fictif de ${file}\n`);
  }
  return { root, packageDirectory: path.join(root, packageDirectory) };
}

test('manifest ties commit, run, target, config and every file hash', async (t) => {
  const { root } = await fixture(t);
  const manifest = await createManifest({ root, target: 'previsualisation', commit, run: '42' });
  assert.equal(manifest.commit, commit);
  assert.equal(manifest.run, '42');
  assert.equal(manifest.url, targets.previsualisation.url);
  assert.deepEqual(Object.keys(manifest.files), publicFiles);
  assert.deepEqual(Object.keys(manifest.control), controlFiles);
  assert.match(manifest.config.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(await verifyManifest({ root, manifest }), []);
  assert.deepEqual(parseManifest(JSON.parse(JSON.stringify(manifest))), manifest);
  await assert.rejects(createManifest({ root, target: 'previsualisation', commit: 'abc', run: '42' }), /SHA complet/);
  await assert.rejects(createManifest({ root, target: 'previsualisation', commit, run: '' }), /exécution invalide/);
});

test('a deliberate difference on a test copy fails the manifest check', async (t) => {
  const { root, packageDirectory } = await fixture(t);
  const manifest = await createManifest({ root, target: 'previsualisation', commit, run: '42' });
  await writeFile(path.join(packageDirectory, 'index.html'), 'accueil modifié\n');
  await writeFile(path.join(packageDirectory, 'secret.txt'), 'x');
  await rm(path.join(packageDirectory, 'robots.txt'));
  await writeFile(path.join(packageDirectory, '_headers'), '/*\n');
  await writeFile(path.join(root, targets.previsualisation.config), '{}');
  const failures = (await verifyManifest({ root, manifest })).join('\n');
  for (const expected of [/index.html : empreinte différente/, /secret.txt : fichier hors manifeste/, /robots.txt : absent/,
    /_headers : empreinte différente/, /wrangler.previsualisation.jsonc : empreinte différente/]) {
    assert.match(failures, expected);
  }
  assert.match((await verifyManifest({ root, manifest: { ...manifest, url: 'https://auto-pieces-equipements.fr/' } })).join('\n'), /Cible ou configuration/);
});

test('deployed version is read from the Wrangler output, exactly once', () => {
  const deploy = JSON.stringify({ type: 'deploy', version: 1, version_id: '729d1f12-64f1-4202-ba93-6964d2934cb4' });
  assert.equal(deployedVersion(`{"type":"wrangler-session","version":1}\n${deploy}\n`), '729d1f12-64f1-4202-ba93-6964d2934cb4');
  assert.throws(() => deployedVersion('{"type":"wrangler-session"}\n'), /0 trouvée/);
  assert.throws(() => deployedVersion(`${deploy}\n${deploy}\n`), /2 trouvée/);
  assert.throws(() => parseManifest({ schema: 1, target: 'production' }), /Manifeste invalide/);
});

test('preview workflow is manual, main only, approved, pinned and keeps secrets in the deploy job', () => {
  const on = /^on:\n([\s\S]*?)\n\S/m.exec(workflow)?.[1] ?? '';
  assert.equal(on.trim(), 'workflow_dispatch:');
  assert.match(workflow, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(workflow, /pull_request|push:|schedule:|workflow_run|write-all|id-token|contents: write/);
  for (const use of workflow.matchAll(/uses: (\S+)/g)) assert.match(use[1] ?? '', /^actions\/[\w-]+@[0-9a-f]{40}$/);
  const jobs = workflow.split(/\n {2}(?=[a-z]+:\n)/);
  const deploy = jobs.find(job => job.startsWith('deploy:')) ?? '';
  assert.match(deploy, /environment:\n {6}name: cloudflare-previsualisation/);
  for (const job of ['build:', 'deploy:']) {
    assert.match(jobs.find(part => part.startsWith(job)) ?? '', /if: github.ref == 'refs\/heads\/main'/, job);
  }
  assert.equal([...workflow.matchAll(/secrets\./g)].length, 2);
  assert.match(deploy, /Refuse an empty Cloudflare token[\s\S]*exit 1[\s\S]*Deploy the preview/);
  assert.match(deploy, /secrets\.CLOUDFLARE_API_TOKEN_PREVISUALISATION/);
  assert.match(deploy, /manifest.mjs verify previsualisation[\s\S]*wrangler deploy --config wrangler.previsualisation.jsonc[\s\S]*manifest.mjs record/);
  assert.doesNotMatch(workflow, /wrangler\.jsonc|dist-cloudflare\/|auto-pieces-equipements\.fr/);
  assert.match(workflow, /cloudflare-recette.mjs --previsualisation --url https:\/\/ape-previsualisation-statique\.auto-pieces-equipements\.workers\.dev\//);
});
