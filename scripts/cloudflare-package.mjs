import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { publicFiles } from './site-config.mjs';

/** Fichiers de contrôle Cloudflare : lus par l'hébergeur, jamais servis. */
export const controlFiles = ['_redirects', '_headers'];

/** @param {Uint8Array} bytes */
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

/**
 * Règles attendues dans `_redirects` : `/` et chaque page HTML sans extension,
 * en réécriture interne (200) vers le fichier publié. Aucune règle générale.
 * @param {readonly string[]} files
 */
export function expectedRewrites(files = publicFiles) {
  return ['/ /index.html 200', ...files.filter(file => file.endsWith('.html'))
    .map(file => `/${file.slice(0, -'.html'.length)} /${file} 200`)];
}

/** @param {string} content */
export function readRules(content) {
  return content.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
}

/** @param {string} directory @returns {Promise<string[]>} */
async function listFiles(directory, prefix = '') {
  /** @type {string[]} */
  const files = [];
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listFiles(directory, relative));
    else files.push(relative);
  }
  return files;
}

/**
 * Garde du noindex : obligatoire sur toute la prévisualisation, interdit en production.
 * @param {string} headers contenu de `_headers`
 * @param {'production' | 'previsualisation'} mode
 */
export function checkIndexingRules(headers, mode) {
  const rules = readRules(headers);
  const robots = rules.filter(rule => /^x-robots-tag\s*:/i.test(rule));
  if (mode === 'production') {
    if (robots.length) throw new Error('_headers : X-Robots-Tag interdit dans le paquet de production.');
    return;
  }
  const globalIndex = rules.indexOf('/*');
  if (globalIndex === -1 || !/^x-robots-tag\s*:\s*noindex$/i.test(rules[globalIndex + 1] ?? '') || robots.length !== 1) {
    throw new Error('_headers : la prévisualisation exige une seule règle /* avec X-Robots-Tag: noindex.');
  }
}

/**
 * Construit le paquet Cloudflare par liste explicite depuis un dist/ déjà validé.
 * @param {{distDirectory: string, controlDirectory: string, outputDirectory: string, files?: readonly string[],
 * mode?: 'production' | 'previsualisation'}} options
 */
export async function buildCloudflarePackage({ distDirectory, controlDirectory, outputDirectory, files = publicFiles, mode = 'production' }) {
  checkIndexingRules(await readFile(path.join(controlDirectory, '_headers'), 'utf8'), mode);
  const rules = readRules(await readFile(path.join(controlDirectory, '_redirects'), 'utf8'));
  const expected = expectedRewrites(files);
  if (rules.length !== expected.length || rules.some((rule, index) => rule !== expected[index])) {
    throw new Error('_redirects : règles différentes du contrat (/ et pages HTML sans extension, statut 200).');
  }
  const extra = (await listFiles(distDirectory)).filter(file => !files.includes(file));
  if (extra.length) throw new Error(`dist/ contient des fichiers hors liste publique : ${extra.join(', ')}`);

  await rm(outputDirectory, { recursive: true, force: true });
  /** @type {Record<string, string>} */
  const hashes = {};
  for (const file of files) {
    const destination = path.join(outputDirectory, file);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(distDirectory, file), destination);
    const [source, copy] = await Promise.all([readFile(path.join(distDirectory, file)), readFile(destination)]);
    if (sha(source) !== sha(copy)) throw new Error(`${file} : copie non identique.`);
    hashes[file] = sha(copy);
  }
  for (const file of controlFiles) await copyFile(path.join(controlDirectory, file), path.join(outputDirectory, file));
  const packaged = (await listFiles(outputDirectory)).sort();
  const allowed = [...files, ...controlFiles].sort();
  if (packaged.length !== allowed.length || packaged.some((file, index) => file !== allowed[index])) {
    throw new Error('Paquet Cloudflare : contenu différent de la liste publique et des fichiers de contrôle.');
  }
  return { files: files.length, controlFiles: controlFiles.length, hashes };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const preview = process.argv.includes('--previsualisation');
  try {
    const report = await buildCloudflarePackage({
      distDirectory: path.join(root, 'dist'),
      controlDirectory: path.join(root, preview ? 'cloudflare/controle-previsualisation' : 'cloudflare/controle'),
      outputDirectory: path.join(root, preview ? 'dist-cloudflare-previsualisation' : 'dist-cloudflare'),
      mode: preview ? 'previsualisation' : 'production'
    });
    console.log(`Paquet Cloudflare${preview ? ' de prévisualisation (noindex)' : ''} : ${report.files} fichiers publics identiques à dist/, ${report.controlFiles} fichiers de contrôle.`);
  } catch (error) {
    console.error(`Paquet Cloudflare impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
    process.exitCode = 1;
  }
}
