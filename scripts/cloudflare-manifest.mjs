import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { controlFiles } from './cloudflare-package.mjs';
import { publicFiles } from './site-config.mjs';

/** Cibles connues : une seule pour l'instant, la prévisualisation workers.dev. */
export const targets = {
  previsualisation: {
    config: 'cloudflare/wrangler.previsualisation.jsonc',
    packageDirectory: 'dist-cloudflare-previsualisation',
    url: 'https://ape-previsualisation-statique.auto-pieces-equipements.workers.dev/'
  }
};

/** @typedef {keyof typeof targets} Target */
/**
 * @typedef {{schema: 1, target: Target, url: string, commit: string, run: string,
 * config: {file: string, sha256: string}, files: Record<string, string>,
 * control: Record<string, string>, cloudflareVersion?: string}} Manifest
 */

/** @param {Uint8Array} bytes */
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/** @param {string} directory @returns {Promise<string[]>} */
async function listFiles(directory, prefix = '') {
  /** @type {string[]} */
  const files = [];
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(directory, relative));
    else files.push(relative);
  }
  return files.sort();
}

/** @param {unknown} value @returns {value is Target} */
export function isTarget(value) {
  return typeof value === 'string' && Object.hasOwn(targets, value);
}

/**
 * Manifeste de preuve : relie commit, exécution, cible, configuration et empreintes.
 * @param {{root: string, target: Target, commit: string, run: string}} options
 * @returns {Promise<Manifest>}
 */
export async function createManifest({ root, target, commit, run }) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Commit invalide : SHA complet attendu.');
  if (!/^\d+$/.test(run)) throw new Error('Identifiant d\'exécution invalide.');
  const { config, packageDirectory, url } = targets[target];
  const directory = path.join(root, packageDirectory);
  /** @type {Record<string, string>} */
  const files = {};
  for (const file of publicFiles) files[file] = sha(await readFile(path.join(directory, file)));
  /** @type {Record<string, string>} */
  const control = {};
  for (const file of controlFiles) control[file] = sha(await readFile(path.join(directory, file)));
  return { schema: 1, target, url, commit, run, config: { file: config, sha256: sha(await readFile(path.join(root, config))) }, files, control };
}

/**
 * Compare le paquet présent au manifeste : fichier manquant, ajouté ou modifié.
 * @param {{root: string, manifest: Manifest}} options
 */
export async function verifyManifest({ root, manifest }) {
  /** @type {string[]} */
  const failures = [];
  if (!isTarget(manifest.target)) return ['Cible inconnue.'];
  const { config, packageDirectory, url } = targets[manifest.target];
  if (manifest.url !== url || manifest.config.file !== config) failures.push('Cible ou configuration différente de la cible connue.');
  if (sha(await readFile(path.join(root, config))) !== manifest.config.sha256) failures.push(`${config} : empreinte différente.`);
  const directory = path.join(root, packageDirectory);
  const expected = { ...manifest.files, ...manifest.control };
  const present = await listFiles(directory);
  for (const file of present) if (!Object.hasOwn(expected, file)) failures.push(`${file} : fichier hors manifeste.`);
  for (const [file, hash] of Object.entries(expected)) {
    if (!present.includes(file)) failures.push(`${file} : absent du paquet.`);
    else if (sha(await readFile(path.join(directory, file))) !== hash) failures.push(`${file} : empreinte différente.`);
  }
  return failures;
}

/** @param {unknown} value @returns {Manifest} */
export function parseManifest(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Manifeste invalide.');
  const record = /** @type {Record<string, unknown>} */ (value);
  const configValue = record.config;
  if (record.schema !== 1 || !isTarget(record.target) || typeof record.url !== 'string' || typeof record.commit !== 'string'
    || typeof record.run !== 'string' || typeof configValue !== 'object' || configValue === null
    || typeof record.files !== 'object' || record.files === null || typeof record.control !== 'object' || record.control === null) {
    throw new Error('Manifeste invalide.');
  }
  return /** @type {Manifest} */ (value);
}

/**
 * Lit la sortie ND-JSON de Wrangler (WRANGLER_OUTPUT_FILE_PATH) et renvoie la version déployée.
 * @param {string} content
 */
export function deployedVersion(content) {
  /** @type {string[]} */
  const versions = [];
  for (const line of content.split(/\r?\n/)) {
    if (!line.trim()) continue;
    /** @type {unknown} */
    const entry = JSON.parse(line);
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
      const record = /** @type {Record<string, unknown>} */ (entry);
      if (record.type === 'deploy' && typeof record.version_id === 'string') versions.push(record.version_id);
    }
  }
  if (versions.length !== 1) throw new Error(`Sortie Wrangler : une version déployée attendue, ${versions.length} trouvée(s).`);
  return /** @type {string} */ (versions[0]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const [command, target, manifestPath, extra] = process.argv.slice(2);
  try {
    if (!isTarget(target) || !manifestPath) throw new Error('Usage : create|verify|record <cible> <manifeste.json> [sortie-wrangler]');
    const file = path.resolve(manifestPath);
    if (command === 'create') {
      const manifest = await createManifest({ root, target, commit: process.env.GITHUB_SHA ?? '', run: process.env.GITHUB_RUN_ID ?? '' });
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
      console.log(`Manifeste ${target} : ${Object.keys(manifest.files).length} fichiers publics, commit ${manifest.commit}.`);
    } else if (command === 'verify' || command === 'record') {
      const manifest = parseManifest(JSON.parse(await readFile(file, 'utf8')));
      if (manifest.target !== target) throw new Error('Cible du manifeste différente.');
      if (process.env.GITHUB_SHA && manifest.commit !== process.env.GITHUB_SHA) throw new Error('Commit du manifeste différent du commit de l\'exécution.');
      const failures = await verifyManifest({ root, manifest });
      if (failures.length) throw new Error(failures.join('\n'));
      if (command === 'record') {
        if (!extra) throw new Error('Sortie Wrangler manquante.');
        manifest.cloudflareVersion = deployedVersion(await readFile(path.resolve(extra), 'utf8'));
        await writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
        console.log(`Version Cloudflare ${manifest.cloudflareVersion} rattachée au commit ${manifest.commit}.`);
      } else {
        console.log(`Paquet conforme au manifeste ${target} (commit ${manifest.commit}).`);
      }
    } else {
      throw new Error('Commande inconnue : create, verify ou record.');
    }
  } catch (error) {
    console.error(`Manifeste Cloudflare : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
    process.exitCode = 1;
  }
}
