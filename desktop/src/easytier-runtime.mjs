import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {existsSync,mkdirSync,chmodSync,copyFileSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';

const exec=promisify(execFile), version='v2.6.4';
const releases={
  'win32:x64':['windows-x86_64','27af91e270e554709b048bd32327fefd2dfce5062ae1e8701af7550c6f525f84'],
  'win32:arm64':['windows-arm64','37023f8a3451c9234b17ee2089a03dc344ce90d803b5b359cb6c46682b0549b4'],
  'darwin:x64':['macos-x86_64','89fc28a6e6995259d76ce3f11775220e8a21c760e94df91a6a9db30a69b6982e'],
  'darwin:arm64':['macos-aarch64','4be1882d1aa36d31c1d6ba0596f2cf8a097e371f8da124212324b2e0f8df7e4b']
};

function releasePaths(root) {
  const release=releases[process.platform+':'+process.arch];
  if (!release) throw Error('本机架构暂无 EasyTier 运行包');
  const [target,sha256]=release, windows=process.platform==='win32';
  const directory=path.join(root,'easytier'), installed=path.join(directory,version+'-'+target);
  const binary=windows?'easytier-core.exe':'easytier-core', core=path.join(installed,binary);
  return {target,sha256,windows,directory,installed,binary,core};
}

export function bundledEasyTier(root) {
  const {core}=releasePaths(root);
  if (!existsSync(core)) throw Error('当前安装缺少内置 EasyTier 内核，请安装完整桌面发行包');
  return core;
}

export async function prepareEasyTier(root, suppliedArchive) {
  const {target,sha256,windows,directory,installed,binary,core}=releasePaths(root);
  if (existsSync(core)) return core;
  mkdirSync(directory,{recursive:true,mode:0o700});
  const filename='easytier-'+target+'-'+version+'.zip', archive=path.join(directory,filename);
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  let contents=suppliedArchive?readFileSync(suppliedArchive):existsSync(archive)?readFileSync(archive):null;
  if (suppliedArchive && digest(contents)!==sha256) throw Error('EasyTier 安装包校验失败');
  if (!contents || digest(contents)!==sha256) {
    const url='https://github.com/EasyTier/EasyTier/releases/download/'+version+'/'+filename;
    const response=await fetch(url,{signal:AbortSignal.timeout(35000)});
    if (!response.ok) throw Error('EasyTier 下载失败，HTTP '+response.status);
    contents=Buffer.from(await response.arrayBuffer());
    if (digest(contents)!==sha256) throw Error('EasyTier 安装包校验失败');
  }
  if (!existsSync(archive)||digest(readFileSync(archive))!==sha256) writeFileSync(archive,contents,{mode:0o600});
  const stage=path.join(directory,'install-'+randomUUID()), extract=path.join(stage,'extract'), result=path.join(stage,'runtime');
  mkdirSync(extract,{recursive:true});
  mkdirSync(result);
  try {
    await (windows?exec('tar.exe',['-xf',archive,'-C',extract],{windowsHide:true,timeout:30000}):
      exec('/usr/bin/ditto',['-x','-k',archive,extract],{timeout:30000}));
    const folder=[extract,...readdirSync(extract,{withFileTypes:true}).filter(item=>item.isDirectory())
      .map(item=>path.join(extract,item.name))].find(candidate=>existsSync(path.join(candidate,binary)));
    if (!folder) throw Error('EasyTier 安装包缺少核心程序');
    for (const file of [binary,...(windows?['Packet.dll','WinDivert64.sys','wintun.dll']:[])]) {
      const source=path.join(folder,file);
      if (existsSync(source)) copyFileSync(source,path.join(result,file));
    }
    chmodSync(path.join(result,binary),0o700);
    renameSync(result,installed);
    return core;
  } finally {
    rmSync(stage,{recursive:true,force:true});
  }
}

export function writeEasyTierConfig(root,id,options) {
  const directory=path.join(root,'easytier'), file=path.join(directory,'network.toml');
  mkdirSync(directory,{recursive:true,mode:0o700});
  const quoted=value=>JSON.stringify(value);
  const text=[
    'instance_name = "butlermesh"', 'hostname = '+quoted('butlermesh-'+id.slice(0,12)),
    'ipv4 = '+quoted(options.virtualIP+'/24'),
    'listeners = ["tcp://0.0.0.0:0", "udp://0.0.0.0:0"]',
    ...options.peers.flatMap(uri=>['','[[peer]]','uri = '+quoted(uri)]),
    '', '[network_identity]','network_name = '+quoted(options.networkName),'network_secret = '+quoted(options.networkSecret),
    '', '[flags]', 'enable_encryption = true', 'no_tun = true', 'disable_upnp = true', 'private_mode = true',''
  ].join('\n');
  const temporary=file+'.tmp';
  writeFileSync(temporary,text,{mode:0o600});
  renameSync(temporary,file);
  return file;
}
