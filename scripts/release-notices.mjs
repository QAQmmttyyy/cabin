// Inputs are cargo metadata for the two locked macOS builds, including build tools.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { strict as assert } from 'node:assert';

setTimeout(() => process.exit(124), 15_000).unref();
const read = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(read(path));
const texts = new Map();
const packages = new Map();
for (const file of process.argv.slice(2)) {
  for (const pkg of json(file).packages) {
    if (!pkg.source) {
      assert(['cabin-cli', 'cabin-core', 'cabin-desktop'].includes(pkg.name));
      continue;
    }
    assert.equal(pkg.source, 'registry+https://github.com/rust-lang/crates.io-index');
    packages.set(`${pkg.name}@${pkg.version}`, pkg);
  }
}
assert([...packages.values()].some(p => p.name === 'tauri'));
const novnc = 'desktop/node_modules/@novnc/novnc';
function notice(name, license, url, dir, extra = []) {
  const files = readdirSync(dir).filter(f => /^(licen[sc]e|notice|copying|copyright)/i.test(f)).sort();
  const contents = files.map(f => read(join(dir, f))).concat(extra);
  assert(license && contents.length && contents.every(t => t.trim()), `Missing notice: ${name}`);
  const refs = contents.map(text => {
    const value = text.trim();
    if (!texts.has(value)) texts.set(value, texts.size + 1);
    return `[${texts.get(value)}]`;
  });
  console.log(`${name} · ${license} · ${refs.join(' ')}\n${url}\n`);
}
console.log('Cabin — Third-party notices and corresponding source archives (including build dependencies)\n');
for (const [id, pkg] of [...packages].sort(([a], [b]) => a.localeCompare(b, 'en'))) {
  const { name, version, repository } = pkg;
  const extra = [];
  // These archives refer to a license at the upstream workspace root.
  if (repository === 'https://github.com/madsmtm/objc2') extra.push(read('docs/objc2-LICENSE.md'));
  if (id === 'alloc-stdlib@0.3.0') {
    const sibling = packages.get('alloc-no-stdlib@3.0.0');
    assert.equal(sibling.repository, repository);
    extra.push(read(join(dirname(sibling.manifest_path), 'LICENSE')));
  }
  if (pkg.license === 'MPL-2.0') extra.push(read(`${novnc}/docs/LICENSE.MPL-2.0`));
  notice(id, pkg.license, `https://crates.io/api/v1/crates/${name}/${version}/download`, dirname(pkg.manifest_path), extra);
}
for (const [path, pkg] of Object.entries(json('desktop/package-lock.json').packages)) {
  if (!path || pkg.dev) continue;
  const dir = `desktop/${path}`;
  const installed = json(`${dir}/package.json`);
  assert.equal(installed.version, pkg.version);
  assert(pkg.resolved.startsWith('https://registry.npmjs.org/'));
  const extra = [];
  if (dir === novnc) {
    for (const f of ['AUTHORS', 'docs/LICENSE.MPL-2.0', 'docs/LICENSE.BSD-2-Clause', 'docs/LICENSE.BSD-3-Clause', 'vendor/pako/LICENSE']) extra.push(read(`${dir}/${f}`));
    const des = read(`${dir}/core/crypto/des.js`).split('const PC2 =');
    assert.equal(des.length, 2);
    extra.push(des[0]);
  }
  notice(`${installed.name}@${pkg.version}`, pkg.license, pkg.resolved, dir, extra);
}
for (const [text, index] of texts) console.log(`\n[${index}]\n${text}`);
process.stdout.write('', () => process.exit(0));
