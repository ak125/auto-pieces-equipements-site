/** Decode the entities used in the site's generated HTML attributes. @param {string} value */
function decodeAttribute(value) {
  /** @type {Record<string, string>} */
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt);/gi, (entity, key) => {
    if (!key.startsWith('#')) return named[key.toLowerCase()] ?? entity;
    const point = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : '\uFFFD';
  });
}

/** Read our static HTML, not a general HTML parser.
 * @param {string} html
 * @param {{includeTemplateContents?: boolean}} [options]
 */
export function elements(html, { includeTemplateContents = true } = {}) {
  /** @type {string[]} */
  const styles = [];
  const markup = html.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<(script|style|textarea|title)\b[^>]*>)([\s\S]*?)<\/\2\s*>/gi, (_, opening, tag, text) => {
      if (tag.toLowerCase() === 'style') styles.push(text);
      return opening;
    });
  let templateDepth = 0;
  return [...markup.matchAll(/<(\/?)([a-z][\w:-]*)\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)].flatMap(match => {
    const closing = match[1] === '/';
    const tag = match[2]?.toLowerCase();
    const css = !closing && tag === 'style' ? styles.shift() : undefined;
    // The outer template element belongs to the document; its contents do not.
    const inTemplateContents = templateDepth > 0;
    if (!includeTemplateContents && tag === 'template') {
      templateDepth = Math.max(0, templateDepth + (closing ? -1 : 1));
    }
    if (closing || (!includeTemplateContents && inTemplateContents)) return [];
    /** @type {Map<string, string>} */
    const attributes = new Map();
    for (const attribute of match[0].matchAll(/\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
      if (attribute[1]) attributes.set(attribute[1].toLowerCase(), decodeAttribute(attribute[2] ?? attribute[3] ?? attribute[4] ?? ''));
    }
    return [{ tag, attributes, css }];
  });
}

/**
 * Static site syntax: quoted imports and url(), ignoring CSS comments and
 * unrelated strings. Relative URLs resolve from the sheet that contains them.
 * @param {string} css
 */
function* cssReferences(css) {
  const tokens = /\/\*[\s\S]*?\*\/|@import\s*(?:"([^"]*)"|'([^']*)')|\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^'")]*?))\s*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi;
  for (const match of css.matchAll(tokens)) {
    const url = match.slice(1).find(value => value !== undefined);
    if (url) yield url;
  }
}

/** Read URL tokens before their descriptors. A comma can be part of a data URL.
 * @param {string} value
 */
function* srcsetReferences(value) {
  const token = /[^\t\n\f\r ]+/gy;
  while (token.lastIndex < value.length) {
    while (/[\t\n\f\r ,]/.test(value[token.lastIndex] ?? '')) token.lastIndex++;
    const url = token.exec(value)?.[0];
    if (!url) break;
    yield url.replace(/,+$/, '');
    if (!url.endsWith(',')) {
      const separator = value.indexOf(',', token.lastIndex);
      if (separator === -1) break;
      token.lastIndex = separator + 1;
    }
  }
}

/**
 * Check the published HTML without requesting external services.
 * @param {Map<string, string>} pages HTML read from the publication artifact.
 * @param {readonly string[]} publicFiles
 * @param {Map<string, string>} [stylesheets] CSS read from the same artifact.
 * @returns {string[]}
 */
export function checkPublicReferences(pages, publicFiles, stylesheets = new Map()) {
  const origin = 'https://auto-pieces-equipements.fr';
  const allowed = new Set(publicFiles);
  const documents = new Map([...pages].map(([file, html]) => [file, elements(html, { includeTemplateContents: false })]));
  /** @type {Map<string, Set<string>>} */
  const anchors = new Map();
  /** @type {string[]} */
  const failures = [];
  for (const [file, nodes] of documents) {
    /** @type {Set<string>} */
    const ids = new Set();
    /** @type {Set<string>} */
    const targets = new Set();
    for (const { tag, attributes } of nodes) {
      const id = attributes.get('id');
      if (id) {
        if (ids.has(id)) failures.push(`${file}: identifiant HTML dupliqué (${id})`);
        ids.add(id);
        targets.add(id);
      }
      const name = tag === 'a' ? attributes.get('name') : undefined;
      if (name) targets.add(name);
      if (tag === 'base' && attributes.has('href')) failures.push(`${file}: base href non prise en charge dans le site statique`);
    }
    anchors.set(file, targets);
  }
  /** @param {string} file @param {string} attribute @param {string} reference */
  function check(file, attribute, reference) {
    const pageUrl = new URL(file === 'index.html' ? '/' : '/' + file, origin);
    let url;
    try { url = new URL(reference, pageUrl); }
    catch {
      failures.push(`${file}: ${attribute} invalide (${reference})`);
      return;
    }
    if (url.origin !== origin) return;
    let target;
    let fragment;
    try {
      target = decodeURIComponent(url.pathname).slice(1) || 'index.html';
      fragment = decodeURIComponent(url.hash.slice(1).split(':~:')[0] ?? '');
    } catch {
      failures.push(`${file}: encodage de référence invalide (${reference})`);
      return;
    }
    if (!allowed.has(target)) {
      failures.push(`${file}: ${attribute} vers un fichier non publié (${reference})`);
    } else if (attribute === 'href' && fragment && fragment.toLowerCase() !== 'top' &&
      anchors.has(target) && !anchors.get(target)?.has(fragment)) {
      failures.push(`${file}: ancre absente dans ${target} (${reference})`);
    }
  }
  for (const [file, nodes] of documents) {
    for (const { attributes, css } of nodes) {
      for (const attribute of ['href', 'src']) {
        const reference = attributes.get(attribute);
        if (reference) check(file, attribute, reference);
      }
      for (const url of srcsetReferences(attributes.get('srcset') ?? '')) check(file, 'srcset', url);
      for (const style of [css, attributes.get('style')]) {
        if (style) for (const url of cssReferences(style)) check(file, 'CSS', url);
      }
    }
  }
  for (const [file, css] of stylesheets) {
    for (const url of cssReferences(css)) check(file, 'CSS', url);
  }
  return failures;
}
