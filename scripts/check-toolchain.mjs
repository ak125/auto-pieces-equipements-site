import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** @param {unknown} value @returns {Record<string, unknown>} */
function record(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value) : {};
}

/** @param {unknown} value */
function string(value) {
  return typeof value === 'string' ? value : '';
}

/** @param {string} root @returns {Promise<string[]>} */
export async function checkToolchain(root) {
  const nodeVersion = (await readFile(path.join(root, '.nvmrc'), 'utf8')).trim();
  /** @type {unknown} */
  const siteJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const site = record(siteJson);
  /** @type {string[]} */
  const failures = [];
  const exactVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  const packageManager = string(site.packageManager);
  const npmVersion = packageManager.startsWith('npm@') ? packageManager.slice(4) : '';
  if (!exactVersion.test(nodeVersion)) failures.push('.nvmrc : version Node stable exacte requise.');
  if (!exactVersion.test(npmVersion)) failures.push('package.json : packageManager doit fixer une version npm stable exacte.');
  if (failures.length) return failures;

  const nodeMajor = Number(nodeVersion.split('.')[0]);
  const npmMajor = Number(npmVersion.split('.')[0]);
  const typescript = string(record(site.devDependencies).typescript);
  if (!exactVersion.test(typescript)) failures.push('package.json : TypeScript doit avoir une version stable exacte.');
  const nodeTypes = string(record(site.devDependencies)['@types/node']);
  if (!exactVersion.test(nodeTypes) || Number(nodeTypes.split('.')[0]) !== nodeMajor) {
    failures.push('package.json : @types/node doit être épinglé à la majeure de .nvmrc.');
  }

  /** @type {unknown} */
  const cloudflareJson = JSON.parse(await readFile(path.join(root, 'cloudflare', 'package.json'), 'utf8'));
  const cloudflare = record(cloudflareJson);
  const wrangler = string(record(cloudflare.devDependencies).wrangler);
  if (!exactVersion.test(wrangler)) failures.push('cloudflare/package.json : Wrangler doit avoir une version stable exacte.');
  if (cloudflare.private !== true) failures.push('cloudflare/package.json : manifeste privé requis.');
  if (Object.keys(record(cloudflare.dependencies)).length || Object.keys(record(cloudflare.scripts)).length) {
    failures.push('cloudflare/package.json : outil isolé, sans dépendance d\'exécution ni script.');
  }

  for (const [directory, manifest] of /** @type {[string, Record<string, unknown>][]} */ ([['', site], ['cloudflare', cloudflare]])) {
    const label = path.join(directory, 'package.json');
    if (manifest.packageManager !== packageManager) failures.push(`${label} : packageManager doit être aligné sur le site.`);
    const engines = record(manifest.engines);
    if (engines.node !== `>=${nodeVersion} <${nodeMajor + 1}`) failures.push(`${label} : engines.node doit suivre .nvmrc et borner la majeure.`);
    if (engines.npm !== `>=${npmVersion} <${npmMajor + 1}`) failures.push(`${label} : engines.npm doit suivre packageManager et borner la majeure.`);
    if (manifest === site && record(manifest.devDependencies).typescript !== typescript) failures.push(`${label} : TypeScript doit être aligné sur le site.`);

    const npmrc = await readFile(path.join(root, directory, '.npmrc'), 'utf8');
    // The last declaration wins, as in an npm ini configuration.
    const settings = new Map(npmrc.split(/\r?\n/).flatMap(line => {
      const match = /^\s*(engine-strict|save-exact)\s*=\s*(.*?)\s*$/.exec(line);
      return match?.[1] && match[2] !== undefined ? [[match[1], match[2]]] : [];
    }));
    for (const key of ['engine-strict', 'save-exact']) {
      if (settings.get(key) !== 'true') failures.push(`${path.join(directory, '.npmrc')} : ${key}=true requis.`);
    }
  }
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const failures = await checkToolchain(fileURLToPath(new URL('../', import.meta.url)));
    if (failures.length) {
      console.error(failures.join('\n'));
      process.exitCode = 1;
    } else {
      console.log('Socle aligné : Node, npm, TypeScript et types Node cohérents.');
    }
  } catch (error) {
    console.error(`Contrôle du socle impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
    process.exitCode = 1;
  }
}
