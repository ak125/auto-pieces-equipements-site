import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkToolchain } from '../scripts/check-toolchain.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));

test('toolchain alignment rejects independent version and installation-policy drift', async (t) => {
  const fixture = await mkdtemp(path.join(tmpdir(), 'auto-pieces-toolchain-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const files = ['.nvmrc', 'package.json', '.npmrc', 'cloudflare/package.json', 'cloudflare/.npmrc'];
  const originals = new Map();
  await mkdir(path.join(fixture, 'cloudflare'));
  for (const file of files) {
    const content = await readFile(path.join(repository, file), 'utf8');
    originals.set(file, content);
    await writeFile(path.join(fixture, file), content);
  }
  assert.deepEqual(await checkToolchain(fixture), []);
  const json = mutate => content => {
    const manifest = JSON.parse(content);
    mutate(manifest);
    return JSON.stringify(manifest);
  };
  const scenarios = [
    ['floating Node', '.nvmrc', () => '24', /version Node stable exacte/],
    ['unbounded Node', 'package.json', json(m => { m.engines.node = '>=24.0.0'; }), /engines.node/],
    ['floating npm', 'package.json', json(m => { m.packageManager = 'npm@latest'; }), /packageManager/],
    ['bounded npm engine drift', 'package.json', json(m => { m.engines.npm = '>=11'; }), /engines.npm/],
    ['floating TypeScript', 'package.json', json(m => { m.devDependencies.typescript = '^7.0.2'; }), /version stable exacte/],
    ['wrong Node types major', 'package.json', json(m => { m.devDependencies['@types/node'] = '0.0.0'; }), /@types\/node/],
    ['disabled engine enforcement', '.npmrc', text => text + '\nengine-strict=false\n', /engine-strict=true/],
    ['disabled exact saving', '.npmrc', text => text + '\nsave-exact=false\n', /save-exact=true/],
    ['missing manifest fields', 'package.json', () => '{}', /packageManager/],
    ['floating Wrangler', 'cloudflare/package.json', json(m => { m.devDependencies.wrangler = '^4.176.0'; }), /Wrangler/],
    ['Cloudflare tool npm drift', 'cloudflare/package.json', json(m => { m.packageManager = 'npm@11.0.0'; }), /cloudflare[\\/]package.json : packageManager/],
    ['Cloudflare tool with scripts', 'cloudflare/package.json', json(m => { m.scripts = { postinstall: 'x' }; }), /outil isolé/],
    ['Cloudflare tool without exact saving', 'cloudflare/.npmrc', text => text + '\nsave-exact=false\n', /cloudflare[\\/].npmrc : save-exact/]
  ];
  for (const [name, file, mutate, expected] of scenarios) {
    await t.test(name, async () => {
      await writeFile(path.join(fixture, file), mutate(originals.get(file)));
      try {
        assert.match((await checkToolchain(fixture)).join('\n'), expected);
      } finally {
        await writeFile(path.join(fixture, file), originals.get(file));
      }
    });
  }
});
