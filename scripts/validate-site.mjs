import { execFileSync } from 'node:child_process';
import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicFiles, retiredPages, seoPages } from './site-config.mjs';
import { loadStoreHours, publishedHoursMatch } from './store-hours.mjs';
import { checkPublicReferences, elements } from './check-public-references.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const outputDirectory = path.join(root, 'dist');
const storeHours = await loadStoreHours();
/** @type {string[]} */
const failures = [];
/** @type {Map<string, string>} */
const seenTitles = new Map();
/** @type {Map<string, string>} */
const seenCanonicals = new Map();
const passwordPrefix = ['GOOGLE', 'PASSWORD'].join('_') + '=';
const passwordPattern = new RegExp(
  `${passwordPrefix}(?!VOTRE_MOT_DE_PASSE\\b|your-google-password\\b|<[^>]+>)[^\\s\"'\\x60]+`
);

/** @param {string} value */
const normalize = (value) => value.split(path.sep).join('/');

/** @param {string} directory @param {string} [base] @returns {Promise<string[]>} */
async function walk(directory, base = directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walk(fullPath, base));
    } else {
      files.push(normalize(path.relative(base, fullPath)));
    }
  }
  return files;
}

/** @param {string} content @param {RegExp} pattern @param {string} message */
function requireMatch(content, pattern, message) {
  if (!pattern.test(content)) failures.push(message);
}

/** @param {string} content @param {RegExp} pattern @param {string} message */
function forbidMatch(content, pattern, message) {
  if (pattern.test(content)) failures.push(message);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const builtFiles = (await walk(outputDirectory)).sort();
const expectedFiles = [...publicFiles].sort();

if (JSON.stringify(builtFiles) !== JSON.stringify(expectedFiles)) {
  failures.push(`Le contenu de dist/ ne correspond pas à la liste publique autorisée. Reçu : ${builtFiles.join(', ')}`);
}

for (const page of seoPages) {
  // Validate the artifact uploaded by Pages, not its source copy.
  const content = await readFile(path.join(outputDirectory, page), 'utf8');
  if (!publishedHoursMatch(content, storeHours)) failures.push(`${page}: horaires affichés, bandeau ou données structurées divergents de la source commune`);
  requireMatch(content, /<title>[^<]+<\/title>/i, `${page}: titre manquant`);
  requireMatch(content, /<meta\s+name="description"\s+content="[^"]+"/i, `${page}: meta description manquante`);
  requireMatch(content, /<link\s+rel="stylesheet"\s+href="\/assets\/site\.css">/i, `${page}: feuille de style locale manquante`);
  requireMatch(content, /<meta\s+property="og:image"\s+content="https:\/\/auto-pieces-equipements\.fr\//i, `${page}: image Open Graph manquante`);
  requireMatch(content, /<script\s+type="application\/ld\+json">/i, `${page}: données structurées manquantes`);
  requireMatch(content, /<img\b[^>]+src="\/assets\/images\/products\//i, `${page}: visuel produit local manquant`);
  requireMatch(content, /href="\/mentions-legales\.html"/i, `${page}: lien vers les mentions légales manquant`);
  requireMatch(content, /href="\/politique-confidentialite\.html"/i, `${page}: lien vers la politique de confidentialité manquant`);
  forbidMatch(content, /<(?:script|img)\b[^>]+src=["']https?:\/\//i, `${page}: ressource distante chargée directement`);
  forbidMatch(content, /<link\b[^>]+rel=["']stylesheet["'][^>]+href=["']https?:\/\//i, `${page}: feuille de style distante chargée directement`);

  const title = content.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
  const nodes = elements(content, { includeTemplateContents: false });
  const headingCount = nodes.filter(node => node.tag === 'h1').length;
  if (headingCount !== 1) failures.push(`${page}: H1 principal attendu une fois (reçu : ${headingCount})`);
  const canonicalLinks = nodes.filter(({ tag, attributes }) =>
    tag === 'link' && attributes.get('rel')?.toLowerCase().split(/\s+/).includes('canonical'));
  const canonical = canonicalLinks[0]?.attributes.get('href');
  const expectedCanonical = `https://auto-pieces-equipements.fr/${page === 'index.html' ? '' : page}`;
  if (!canonical) failures.push(`${page}: URL canonique manquante`);
  if (canonicalLinks.length > 1) failures.push(`${page}: plusieurs liens canonical`);
  if (canonical && canonical !== expectedCanonical) {
    failures.push(`${page}: canonical différente de l’URL attendue (${expectedCanonical})`);
  }
  for (const { tag, attributes } of nodes) {
    if (tag !== 'meta' || !['robots', 'googlebot'].includes(attributes.get('name')?.trim().toLowerCase() ?? '')) continue;
    const directives = (attributes.get('content') ?? '').toLowerCase().split(',').map(value => value.trim());
    if (directives.some(value => value === 'noindex' || value === 'none')) {
      failures.push(`${page}: directive bloquant l’indexation dans meta ${attributes.get('name')}`);
    }
  }
  if (title) {
    if (seenTitles.has(title)) failures.push(`${page}: titre dupliqué avec ${seenTitles.get(title)}`);
    seenTitles.set(title, page);
  }
  if (canonical) {
    if (seenCanonicals.has(canonical)) failures.push(`${page}: canonical dupliquée avec ${seenCanonicals.get(canonical)}`);
    seenCanonicals.set(canonical, page);
  }

  for (const match of content.matchAll(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi)) {
    try {
      /** @type {unknown} */
      const data = JSON.parse(match[1] ?? '');
      if (isRecord(data) && Array.isArray(data['@graph'])) {
        for (const entry of /** @type {unknown[]} */ (data['@graph'])) {
          if (!isRecord(entry) || entry['@type'] !== 'AutoPartsStore') continue;
          const address = entry.address;
          if (entry['@id'] !== 'https://auto-pieces-equipements.fr/#store' ||
              entry.name !== 'Auto Pièces Équipements' || !isRecord(address) ||
              String(address.streetAddress).trim().replace(/\s+/g, ' ').toLowerCase() !== '184 avenue aristide briand' ||
              address.postalCode !== '93320' || address.addressLocality !== 'Les Pavillons-sous-Bois' || address.addressCountry !== 'FR') {
            failures.push(`${page}: identité AutoPartsStore incohérente`);
          }
          // Only the confirmed store number, in the two formats used by this project.
          const phone = String(entry.telephone).replace(/[\s.()-]/g, '');
          if (!['+33148479627', '0148479627'].includes(phone)) failures.push(`${page}: téléphone AutoPartsStore incohérent`);
        }
      }
    } catch (error) {
      failures.push(`${page}: JSON-LD invalide (${error instanceof Error ? error.message : 'erreur inconnue'})`);
    }
  }

  for (const imageTag of content.match(/<img\b[^>]*>/gi) || []) {
    requireMatch(imageTag, /\salt="[^"]*"/i, `${page}: image sans attribut alt`);
    requireMatch(imageTag, /\swidth="\d+"/i, `${page}: image sans largeur explicite`);
    requireMatch(imageTag, /\sheight="\d+"/i, `${page}: image sans hauteur explicite`);
  }
}

for (const page of seoPages.filter((file) => file !== 'batterie-voiture-les-pavillons-sous-bois.html')) {
  const content = await readFile(path.join(outputDirectory, page), 'utf8');
  forbidMatch(content, /\b\d+(?:[,.]\d+)?\s*€/i, `${page}: prix non validé ajouté hors de la page batterie`);
}

for (const page of ['mentions-legales.html', 'politique-confidentialite.html']) {
  const content = await readFile(path.join(outputDirectory, page), 'utf8');
  requireMatch(content, /<meta\s+name="robots"\s+content="noindex,follow">/i, `${page}: protection noindex manquante`);
}

/** @type {Map<string, string>} */
const publishedPages = new Map(await Promise.all(publicFiles
  .filter(file => file.endsWith('.html'))
  .map(async file => /** @type {[string, string]} */ ([file, await readFile(path.join(outputDirectory, file), 'utf8')]))));
const deployedHtml = [...publishedPages.values()].join('\n');
/** @type {Map<string, string>} */
const stylesheets = new Map();
for (const file of publicFiles.filter(file => file.endsWith('.css'))) {
  stylesheets.set(file, await readFile(path.join(outputDirectory, file), 'utf8'));
}
failures.push(...checkPublicReferences(publishedPages, publicFiles, stylesheets));

const sitemap = await readFile(path.join(outputDirectory, 'sitemap.xml'), 'utf8');
// Deliberately limited to our flat sitemap format, not a general XML validator.
// No DTD, CDATA, namespaces with prefixes or extensions. Unknown syntax fails closed.
const sitemapBody = sitemap.trim().replace(/^<\?xml\s+version=(["'])1\.0\1\s+encoding=(["'])UTF-8\2\s*\?>\s*/, '')
  .match(/^<urlset\s+xmlns=(["'])http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9\1\s*>([\s\S]*?)<\/urlset>$/)?.[2];
const entries = [...(sitemapBody ?? '').matchAll(/<url\s*>([\s\S]*?)<\/url>/g)];
if (sitemapBody === undefined || sitemapBody.replace(/<url\s*>[\s\S]*?<\/url>/g, '').trim() ||
    entries.some(entry => !/^\s*<loc\s*>[^<>&]+<\/loc>\s*(?:<(lastmod|changefreq|priority)>[^<>&]*<\/\1>\s*)*$/.test(entry[1] ?? ''))) {
  failures.push('sitemap.xml: format non pris en charge (urlset plat, un loc par url, métadonnées simples)');
}
const expectedUrls = new Set(seoPages.map(page => `https://auto-pieces-equipements.fr/${page === 'index.html' ? '' : page}`));
const sitemapUrls = entries.map(entry => entry[1]?.match(/<loc\s*>([^<]*)<\/loc>/)?.[1]?.trim() ?? '');
const seenUrls = new Set();
for (const url of sitemapUrls) {
  if (seenUrls.has(url)) failures.push(`sitemap.xml: URL dupliquée (${url})`);
  seenUrls.add(url);
  if (!expectedUrls.has(url)) failures.push(`sitemap.xml: URL inattendue (${url})`);
}
for (const url of expectedUrls) {
  if (!seenUrls.has(url)) failures.push(`sitemap.xml: URL manquante (${url})`);
}

forbidMatch(deployedHtml, /<form\b/i, 'Un formulaire sans traitement est présent dans le site public');
forbidMatch(deployedHtml, /href=["']#["']/i, 'Un lien factice href="#" est présent dans le site public');
forbidMatch(deployedHtml, /Automecanik/i, 'La marque séparée Automecanik est présente dans le site public');
forbidMatch(deployedHtml, /4[,.]9\s*\/\s*5/i, 'Une note Google figée est présente dans le site public');
forbidMatch(deployedHtml, /demande (?:a bien été|d['’]assistance.*enregistrée)/i, 'Une fausse confirmation de formulaire est présente');
forbidMatch(deployedHtml, /ouvrons demain à/i, 'Une heure de réouverture non fiable est présente');
forbidMatch(deployedHtml, /MasterCard_Logo|Visa_Inc\._logo|PayPal\.svg/i, 'Des logos de paiement non justifiés sont présents');
forbidMatch(deployedHtml, /confirm\s*\(.*GPS/is, 'Une sollicitation GPS intrusive est présente');
forbidMatch(deployedHtml, /cdn\.tailwindcss\.com|fonts\.googleapis\.com|cdnjs\.cloudflare\.com|images\.unsplash\.com/i, 'Une dépendance d’affichage distante est encore présente');

for (const retiredPage of retiredPages) {
  try {
    await access(path.join(root, retiredPage));
    failures.push(`${retiredPage}: page de démonstration encore présente`);
  } catch {
    // L'absence est le résultat attendu.
  }
}

const trackedFiles = execFileSync('git', ['ls-files', '-z'], { cwd: root })
  .toString('utf8')
  .split('\0')
  .filter(Boolean);

const trackedNodeModules = trackedFiles.filter((file) => file.startsWith('node_modules/'));
if (trackedNodeModules.length > 0) {
  failures.push(`node_modules contient encore ${trackedNodeModules.length} fichiers suivis par Git`);
}

for (const file of trackedFiles) {
  let buffer;
  try {
    buffer = await readFile(path.join(root, file));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
    throw error;
  }
  if (buffer.includes(0)) continue;
  const content = buffer.toString('utf8');
  if (/AIza[0-9A-Za-z_-]{20,}/.test(content)) {
    failures.push(`${file}: clé API Google ressemblant à un secret`);
  }
  if (passwordPattern.test(content)) {
    failures.push(`${file}: mot de passe Google ressemblant à un secret`);
  }
}

if (failures.length > 0) {
  console.error('Validation du site échouée :');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Validation réussie : ${seoPages.length} pages SEO, ${builtFiles.length} fichiers publics, aucun secret détecté.`);
