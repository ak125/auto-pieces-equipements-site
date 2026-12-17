import { createHash } from 'node:crypto';

/**
 * Compare every request with an explicit route contract. Never request a
 * destination supplied by the server unless it is the next expected URL.
 * @typedef {{url: string, status: 301 | 302 | 303 | 307 | 308}} Redirect
 * @typedef {{url: string, status: 200, mime: string, sha256: string} | {url: string, status: 404}} Destination
 * @param {{redirects?: Redirect[], destination: Destination, timeoutMs?: number}} options
 */
export async function checkRoute({ redirects = [], destination, timeoutMs = 8000 }) {
  const expected = [...redirects, destination];
  if (redirects.length > 5 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 8000) {
    throw new Error('Limites de parcours invalides');
  }
  const urls = expected.map(({ url }) => {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.hash) {
      throw new Error('URL de parcours invalide');
    }
    return parsed.href;
  });
  if (new Set(urls).size !== urls.length) throw new Error('Boucle dans le parcours attendu');

  /** @type {{url: string, status: number, mime: string, location?: string, sha256?: string}[]} */
  const hops = [];
  const signal = AbortSignal.timeout(timeoutMs);
  for (const [index, step] of expected.entries()) {
    const response = await fetch(step.url, { signal, redirect: 'manual' });
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
    const location = response.headers.get('location');
    const hop = { url: step.url, status: response.status, mime };
    hops.push(hop);
    if (response.status !== 200) await response.body?.cancel();
    if (location !== null) Object.assign(hop, { location });
    if (response.status !== step.status) {
      if (response.status === 200) await response.body?.cancel();
      throw new Error(`${step.url} : HTTP ${response.status}, attendu ${step.status}`);
    }
    if (step.status === 200) {
      if (!response.ok || mime !== step.mime) {
        await response.body?.cancel();
        throw new Error(`${step.url} : type MIME inattendu (${mime})`);
      }
      const sha256 = createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex');
      Object.assign(hop, { sha256 });
      if (sha256 !== step.sha256) throw new Error(`${step.url} : empreinte SHA-256 différente`);
    } else if (step.status !== 404) {
      if (!location) throw new Error(`${step.url} : redirection sans destination`);
      const next = new URL(location, step.url).href;
      if (urls.slice(0, index + 1).includes(next)) throw new Error(`${step.url} : boucle de redirection`);
      if (next !== urls[index + 1]) throw new Error(`${step.url} : destination inattendue (${next})`);
    }
  }
  return hops;
}
