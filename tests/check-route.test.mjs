import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { checkRoute } from '../scripts/check-route.mjs';

test('routing checks each hop, query, MIME and final bytes independently', async t => {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    const routes = {
      '/a?q=1': '/b?q=1', '/b?q=1': 'page.html?q=1',
      '/loop': '/loop', '/lost?q=1': '/page.html', '/offsite': 'https://example.org/'
    };
    if (routes[req.url]) return res.writeHead(301, { Location: routes[req.url] }).end();
    if (req.url === '/page.html?q=1') return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('page');
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const redirect = path => ({ url: base + path, status: 301 });
  const destination = {
    url: base + '/page.html?q=1', status: 200, mime: 'text/html',
    sha256: createHash('sha256').update('page').digest('hex')
  };
  const redirects = [redirect('/a?q=1'), redirect('/b?q=1')];
  const result = await checkRoute({ redirects, destination });
  assert.deepEqual(result.map(hop => hop.status), [301, 301, 200]);
  assert.deepEqual(requests, ['/a?q=1', '/b?q=1', '/page.html?q=1']);
  assert.equal(result[2].sha256, destination.sha256);
  await assert.rejects(checkRoute({ destination: { ...destination, url: base + '/b?q=1' } }), /HTTP 301/);
  await assert.rejects(checkRoute({ redirects: [redirect('/loop')], destination }), /boucle/);
  await assert.rejects(checkRoute({ redirects: [redirect('/lost?q=1')], destination }), /destination inattendue/);
  await assert.rejects(checkRoute({ redirects: [redirect('/offsite')], destination }), /destination inattendue/);
  assert.deepEqual(requests.slice(3), ['/b?q=1', '/loop', '/lost?q=1', '/offsite']);
  await assert.rejects(checkRoute({ redirects, destination: { ...destination, sha256: '0'.repeat(64) } }), /empreinte/);
  await assert.rejects(checkRoute({ destination: { ...destination, mime: 'text/css' } }), /MIME/);
  await assert.rejects(checkRoute({ destination: { url: destination.url, status: 404 } }), /HTTP 200/);
  await checkRoute({ destination: { url: base + '/unknown', status: 404 } });
  await assert.rejects(checkRoute({ redirects: [...redirects, ...redirects, ...redirects], destination }), /Limites/);
  await assert.rejects(checkRoute({ destination, timeoutMs: 8001 }), /Limites/);
});
