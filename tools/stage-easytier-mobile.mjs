import {execFileSync} from 'node:child_process';
import {copyFileSync,existsSync,mkdirSync,readdirSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const revision='8428a89d2dabc94c97d370ec607c6ca142473626';
const [platform,source,targetDirectory,abi='arm64-v8a']=process.argv.slice(2);
if (!['android','ios'].includes(platform)||!source||!targetDirectory) {
  throw Error('用法 node tools/stage-easytier-mobile.mjs android|ios <EasyTier 源码目录> <Cargo target 目录> [Android ABI]');
}
const resolvedSource=path.resolve(source), target=path.resolve(targetDirectory);
if (execFileSync('git',['rev-parse','HEAD'],{cwd:resolvedSource,encoding:'utf8'}).trim()!==revision) {
  throw Error('请使用项目固定的 EasyTier v2.6.4 源码版本');
}
const root=fileURLToPath(new URL('..',import.meta.url));
if (platform==='android') {
  const rust={'arm64-v8a':'aarch64-linux-android','armeabi-v7a':'armv7-linux-androideabi',
    x86_64:'x86_64-linux-android',x86:'i686-linux-android'}[abi];
  if (!rust) throw Error('不支持的 Android ABI');
  const compiled=path.join(target,rust,'release');
  const files=['libeasytier_android_jni.so','libeasytier_ffi.so'];
  if (files.some(name=>!existsSync(path.join(compiled,name)))) throw Error('系统内核和 JNI 库必须先编译完成');
  const destination=path.join(root,'app','src','main','jniLibs',abi);
  mkdirSync(destination,{recursive:true});
  for (const name of files) copyFileSync(path.join(compiled,name),path.join(destination,name));
} else {
  const compiled=path.join(target,'aarch64-apple-ios','release');
  const standard=path.join(compiled,'libeasytier_ffi.a'), deps=path.join(compiled,'deps');
  const hashed=existsSync(deps)?readdirSync(deps).filter(x=>/^libeasytier_ffi-[a-f0-9]+\.a$/.test(x)):[];
  const archive=existsSync(standard)?standard:hashed.length===1?path.join(deps,hashed[0]):null;
  if (!archive) throw Error('请先编译 iOS 的 EasyTier 静态库');
  const destination=path.join(root,'apple','vendor','easytier');
  mkdirSync(destination,{recursive:true});
  copyFileSync(archive,path.join(destination,'libeasytier_ffi.a'));
  writeFileSync(path.join(destination,'EasyTierBridge.h'),[
    '#include <stddef.h>', '#include <stdint.h>',
    'int32_t run_network_instance(const char *configuration);',
    'int32_t retain_network_instance(const char *const *names, size_t length);',''
  ].join('\n'));
  writeFileSync(path.join(destination,'EmbeddedEasyTier.xcconfig'),[
    'OTHER_SWIFT_FLAGS = $(inherited) -D EASYTIER_EMBEDDED',
    'SWIFT_OBJC_BRIDGING_HEADER = $(SRCROOT)/vendor/easytier/EasyTierBridge.h',
    'OTHER_LDFLAGS = $(inherited) -force_load "$(SRCROOT)/vendor/easytier/libeasytier_ffi.a" -framework Security -framework SystemConfiguration -framework CoreFoundation -lc++ -lresolv -liconv',
    ''
  ].join('\n'));
}
console.log('内置 EasyTier 库已放入应用打包目录');
