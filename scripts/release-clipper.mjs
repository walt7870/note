// Stage just the extension on top of the current download manifest. No native package rebuilds.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [previous, output] = process.argv.slice(2);
if (!previous || !output) throw Error('usage: release-clipper.mjs current-manifest.json staging-directory');
const m = JSON.parse(readFileSync(previous));
const manifest = JSON.parse(readFileSync(join(root, 'apps/clipper/manifest.json')));
const version = manifest.version;
const parts = v => v.split('.').map(Number);
const newer = (a, b) => {
  const x = parts(a), y = parts(b);
  for (let i=0; i<4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
if (!/^\d+\.\d+\.\d+\.\d+$/.test(version) || parts(version).some(x => x > 65535) ||
    !newer(version, m.extension?.version || m.version) || !newer(version, m.version)) throw Error('increment clipper version');
const file = 'note-clipper-' + version + '.zip';
const zip = join(root, 'apps/clipper/dist', file);
execFileSync('bash', [join(root, 'apps/clipper/pack.sh')], {stdio:'inherit'});
execFileSync('unzip', ['-tqq', zip]);
const pkg = JSON.parse(execFileSync('unzip',['-p',zip,'manifest.json']));
if (pkg.manifest_version !== 3 || pkg.version !== version || !pkg.key || pkg.key !== manifest.key) throw Error('invalid manifest');
const data = readFileSync(zip);
const display_name = '笔记剪藏-' + version + '-浏览器扩展.zip';
const item = { file, display_name, bytes:data.length, sha256:createHash('sha256').update(data).digest('hex') };
m.extension = { ...m.extension, ...item, version, min_chrome: pkg.minimum_chrome_version };
m.files = [item, ...m.files.filter(x => x.file !== file)];
const out = resolve(output);
mkdirSync(out, {recursive:true});
copyFileSync(zip,join(out,file));
const path = join(out,'manifest.json');
writeFileSync(path,JSON.stringify(m,null,2)+'\n');
execFileSync(process.execPath,[join(root,'apps/download/build.mjs'),path,out],{stdio:'inherit'});
