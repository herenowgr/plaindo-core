// SPDX-License-Identifier: BSD-3-Clause
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run this check with npm run test:pack.');
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
const [output] = process.argv.slice(2);
const parent = await realpath(tmpdir());
const directory = await realpath(await mkdtemp(join(parent, 'plaindo-core-pack-')));
assert.equal(dirname(directory), parent);

function runNpm(args, cwd = root, json = false) {
  return execFileSync(process.execPath, [npm, ...args], { cwd, encoding: 'utf8', stdio: json ? 'pipe' : 'inherit' });
}

async function install(consumer, packages) {
  const dependencies = {};
  const entries = {};
  for (const { name, version, filename, integrity } of packages) {
    const tarball = `file:${relative(consumer, join(directory, filename)).replaceAll('\\', '/')}`;
    dependencies[name] = tarball;
    const source = lock.packages[lock.packages[`node_modules/${name}`].resolved];
    entries[`node_modules/${name}`] = { version, resolved: tarball, integrity, dependencies: source.dependencies };
  }
  const external = Object.fromEntries(Object.entries(lock.packages).filter(([path, entry]) =>
    path.startsWith('node_modules/') && !entry.link && !entry.dev));
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, dependencies }));
  await writeFile(join(consumer, 'package-lock.json'), JSON.stringify({
    lockfileVersion: lock.lockfileVersion, requires: true,
    packages: { '': { dependencies }, ...external, ...entries },
  }));
  runNpm(['ci', '--ignore-scripts', '--no-audit', '--no-fund'], consumer);
}

try {
  const packages = JSON.parse(runNpm(['pack', '--workspaces', '--ignore-scripts', '--json', '--pack-destination', directory], root, true));
  assert.equal(new Set(packages.map(({ version }) => version)).size, 1, 'Release packages must share one version.');
  for (const { name, files } of packages) {
    assert.ok(files.some(({ path }) => path === 'LICENSE'), `${name} must ship its license`);
    assert.ok(files.some(({ path }) => path === 'dist/index.d.ts'), `${name} must ship declarations`);
  }
  const davConsumer = await mkdtemp(join(directory, 'dav-only-'));
  await install(davConsumer, packages.filter(({ name }) => name === '@plaindo/dav-core'));
  await cp(join(root, 'test', 'dav.test.mjs'), join(davConsumer, 'dav.test.mjs'));
  execFileSync(process.execPath, ['--test', 'dav.test.mjs'], { cwd: davConsumer, stdio: 'inherit' });

  const plaindoConsumer = await mkdtemp(join(directory, 'all-packages-'));
  await install(plaindoConsumer, packages);
  await cp(join(root, 'test', 'transfers.test.mjs'), join(plaindoConsumer, 'transfers.test.mjs'));
  execFileSync(process.execPath, ['--test', 'transfers.test.mjs'], { cwd: plaindoConsumer, stdio: 'inherit' });

  if (output) {
    await mkdir(output);
    for (const { filename } of packages) {
      await cp(join(directory, filename), join(output, filename));
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
