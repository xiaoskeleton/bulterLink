import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const source = fileURLToPath(new URL('../native/xiaomi-camera/', import.meta.url));
const target = fileURLToPath(new URL('../desktop/vendor/xiaomi-camera/', import.meta.url));
const windows = process.env.GOOS ? process.env.GOOS === 'windows' : process.platform === 'win32';
const binary = path.join(target, windows ? 'butlerlink-camera.exe' : 'butlerlink-camera');
mkdirSync(target, {recursive: true});
const go = process.env.BUTLERLINK_GO || 'go';
const options = {cwd: source, env: {...process.env, CGO_ENABLED: '0'}};
execFileSync(go, ['build', '-trimpath', '-o', binary, '.'], {...options, stdio: 'inherit'});
copyFileSync(path.join(source, 'LICENSE.go2rtc'), path.join(target, 'LICENSE.go2rtc'));
const format = '{{with .Module}}{{if not .Main}}{{.Path}}{{"\t"}}{{.Dir}}{{end}}{{end}}';
const dependencies = execFileSync(go, ['list', '-deps', '-f', format, '.'], {...options, encoding: 'utf8'});
for (const line of new Set(dependencies.trim().split(/\r?\n/))) {
  const [module, directory] = line.split('\t');
  if (!module || !directory) continue;
  const notices = readdirSync(directory, {withFileTypes: true}).filter(file =>
    file.isFile() && /^(LICEN[CS]E|NOTICE|COPYING|COPYRIGHT)(?:[._-].*)?$/i.test(file.name));
  const folder = path.join(target, 'licenses', ...module.split('/'));
  mkdirSync(folder, {recursive: true});
  for (const {name} of notices) copyFileSync(path.join(directory, name), path.join(folder, name));
}
