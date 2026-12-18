import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { checkRoute } from './check-route.mjs';
import { publicFiles } from './site-config.mjs';
import { verifyPublication } from './verify-publication.mjs';

/** Types attendus, relevés sur GitHub Pages le 17 déc. 2026 et servis par le prototype. */
const mimeByExtension = new Map([
  ['.html', 'text/html'], ['.css', 'text/css'], ['.js', 'text/javascript'], ['.svg', 'image/svg+xml'],
  ['.jpg', 'image/jpeg'], ['.webp', 'image/webp'], ['.txt', 'text/plain'], ['.xml', 'application/xml']
]);

/** @param {string} file */
export function expectedMime(file) {
  if (file === 'CNAME') return 'application/octet-stream';
  const mime = mimeByExtension.get(path.extname(file));
  if (!mime) throw new Error(`${file} : type MIME attendu inconnu.`);
  return mime;
}

/** Chemins qui doivent répondre 404 : privés, de contrôle, inexistants ou avec barre finale. */
export const notFoundPaths = [
  '/package.json', '/.env', '/AGENTS.md', '/scripts/site-config.mjs', '/_redirects', '/_headers',
  '/wrangler.jsonc', '/cloudflare/wrangler.jsonc', '/dist/index.html', '/page-inexistante',
  '/page-inexistante.html', '/batterie-voiture-les-pavillons-sous-bois/', '/index.html/', '/assets/'
];

/**
 * Matrice de routage du prototype : fichiers publics directs, racine, paramètres,
 * pages sans extension et vraies erreurs 404. Aucune redirection n'est acceptée.
 * @param {{baseUrl: string, packageDirectory: string}} options
 */
export async function runRoutingMatrix({ baseUrl, packageDirectory }) {
  /** @type {Map<string, string>} */
  const hashes = new Map();
  for (const file of publicFiles) {
    hashes.set(file, createHash('sha256').update(await readFile(path.join(packageDirectory, file))).digest('hex'));
  }
  /** @param {string} file */
  const hashOf = file => {
    const value = hashes.get(file);
    if (!value) throw new Error(`${file} : empreinte absente.`);
    return value;
  };
  /** @type {{label: string, run: () => Promise<unknown>}[]} */
  const checks = [];
  /** @param {string} route @param {string} file */
  const direct = (route, file) => checks.push({
    label: `${route} → ${file}`,
    run: () => checkRoute({ destination: { url: new URL(route, baseUrl).href, status: 200, mime: expectedMime(file), sha256: hashOf(file) } })
  });
  for (const file of publicFiles) direct(`/${file}`, file);
  direct('/', 'index.html');
  direct('/?utm_source=recette', 'index.html');
  direct('/batterie-voiture-les-pavillons-sous-bois.html?utm_source=recette', 'batterie-voiture-les-pavillons-sous-bois.html');
  for (const file of publicFiles.filter(file => file.endsWith('.html'))) direct(`/${file.slice(0, -'.html'.length)}`, file);
  for (const route of notFoundPaths) {
    checks.push({ label: `${route} → 404`, run: () => checkRoute({ destination: { url: new URL(route, baseUrl).href, status: 404 } }) });
  }
  /** @type {{label: string, ok: boolean, error?: string}[]} */
  const results = [];
  for (const check of checks) {
    try {
      await check.run();
      results.push({ label: check.label, ok: true });
    } catch (error) {
      results.push({ label: check.label, ok: false, error: error instanceof Error ? error.message : 'erreur inconnue' });
    }
  }
  return results;
}

/**
 * Contrôle de l'en-tête X-Robots-Tag sur un échantillon couvrant 200, réécriture et 404 :
 * `noindex` partout en prévisualisation, absent en production.
 * @param {{baseUrl: string, expectNoindex: boolean, routes?: string[]}} options
 */
export async function checkIndexing({ baseUrl, expectNoindex, routes = ['/', '/index.html', '/batterie-voiture-les-pavillons-sous-bois',
  '/robots.txt', '/sitemap.xml', '/assets/site.css', '/CNAME', '/page-inexistante'] }) {
  /** @type {{label: string, ok: boolean, error?: string}[]} */
  const results = [];
  for (const route of routes) {
    try {
      const response = await fetch(new URL(route, baseUrl), { redirect: 'manual', signal: AbortSignal.timeout(8_000) });
      await response.body?.cancel();
      const value = response.headers.get('x-robots-tag');
      const ok = expectNoindex ? value?.trim().toLowerCase() === 'noindex' : value === null;
      results.push(ok ? { label: `${route} X-Robots-Tag`, ok } : { label: `${route} X-Robots-Tag`, ok, error: `valeur ${value ?? 'absente'}` });
    } catch (error) {
      results.push({ label: `${route} X-Robots-Tag`, ok: false, error: error instanceof Error ? error.message : 'erreur inconnue' });
    }
  }
  return results;
}

/**
 * URL distante acceptée : uniquement une prévisualisation HTTPS sur workers.dev,
 * jamais le domaine du magasin.
 * @param {string} value
 */
export function previewBaseUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.workers.dev') || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('URL de prévisualisation refusée : https://<nom>.<compte>.workers.dev/ attendu.');
  }
  return url.href;
}

/** Sentinelle : faux proxy local qui compte toute tentative de sortie de Wrangler. */
async function startProxySentinel() {
  let connections = 0;
  const server = createServer(socket => { connections++; socket.destroy(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Sentinelle réseau indisponible.');
  return { url: `http://127.0.0.1:${address.port}`, count: () => connections, close: () => new Promise(resolve => server.close(() => resolve(undefined))) };
}

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = server.address();
  await new Promise(resolve => server.close(() => resolve(undefined)));
  if (!address || typeof address === 'string') throw new Error('Port local indisponible.');
  return address.port;
}

/** @param {string} baseUrl */
async function waitForServer(baseUrl) {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(new URL('/robots.txt', baseUrl), { signal: AbortSignal.timeout(1_000) });
      await response.body?.cancel();
      return;
    } catch {
      await delay(500);
    }
  }
  throw new Error('Serveur local Wrangler non disponible après 30 secondes.');
}

/**
 * @param {{baseUrl: string, packageDirectory: string, expectNoindex: boolean, remote: boolean}} options
 */
async function runAcceptance({ baseUrl, packageDirectory, expectNoindex, remote }) {
  const matrix = [...await runRoutingMatrix({ baseUrl, packageDirectory }), ...await checkIndexing({ baseUrl, expectNoindex })];
  const publication = await verifyPublication({ artifactDirectory: packageDirectory, baseUrl, attempts: remote ? 3 : 1, delayMs: remote ? 10_000 : 0 });
  const matrixFailures = matrix.filter(result => !result.ok);
  const publicationFailures = publication.results.filter(result => !result.match);
  for (const failure of matrixFailures) console.error(`${failure.label} : ${failure.error}`);
  for (const failure of publicationFailures) console.error(`${failure.file} : HTTP ${failure.status}, contenu ou statut inattendu.`);
  const total = matrix.length + publication.results.length;
  console.log(`Recette ${remote ? 'distante' : 'locale'} : ${total - matrixFailures.length - publicationFailures.length}/${total} contrôles conformes `
    + `(${matrix.length} routes et en-têtes, ${publication.results.length} contrôles de publication) sur ${baseUrl}`);
  return !matrixFailures.length && !publicationFailures.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const preview = process.argv.includes('--previsualisation');
  const urlIndex = process.argv.indexOf('--url');
  const packageDirectory = path.join(root, preview ? 'dist-cloudflare-previsualisation' : 'dist-cloudflare');
  if (urlIndex !== -1) {
    try {
      if (!preview) throw new Error('La recette distante ne vise que la prévisualisation (--previsualisation).');
      const ok = await runAcceptance({ baseUrl: previewBaseUrl(process.argv[urlIndex + 1] ?? ''), packageDirectory, expectNoindex: true, remote: true });
      if (!ok) process.exitCode = 1;
    } catch (error) {
      console.error(`Recette impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
      process.exitCode = 1;
    }
  } else {
    const sentinel = await startProxySentinel();
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}/`;
    const wrangler = path.join(root, 'cloudflare/node_modules/wrangler/bin/wrangler.js');
    const config = preview ? 'wrangler.previsualisation.jsonc' : 'wrangler.jsonc';
    const child = spawn(process.execPath, [wrangler, 'dev', '--config', config, '--ip', '127.0.0.1', '--port', String(port), '--show-interactive-dev-session=false'], {
      cwd: path.join(root, 'cloudflare'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        WRANGLER_SEND_METRICS: 'false',
        CLOUDFLARE_CF_FETCH_ENABLED: 'false',
        WRANGLER_HIDE_BANNER: 'true',
        HTTP_PROXY: sentinel.url, HTTPS_PROXY: sentinel.url, http_proxy: sentinel.url, https_proxy: sentinel.url,
        NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost'
      }
    });
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; });
    child.stderr.on('data', chunk => { log += chunk; });
    let failed = false;
    try {
      await waitForServer(baseUrl);
      failed = !await runAcceptance({ baseUrl, packageDirectory, expectNoindex: preview, remote: false });
    } catch (error) {
      console.error(`Recette impossible : ${error instanceof Error ? error.message : 'erreur inconnue'}`);
      console.error(log.slice(-2_000));
      failed = true;
    } finally {
      child.kill();
      await delay(300);
      const outbound = sentinel.count();
      await sentinel.close();
      if (outbound) {
        console.error(`Appel extérieur détecté : ${outbound} connexion(s) vers la sentinelle réseau.`);
        failed = true;
      } else {
        console.log('Aucune connexion sortante vers la sentinelle réseau pendant la recette.');
      }
    }
    if (failed) process.exitCode = 1;
  }
}
