import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import rules from '../app/src/main/assets/core/mesh-rules.js';

const [version,output]=process.argv.slice(2);
if(!output)throw Error('Usage: node desktop/package-presentation.mjs VERSION OUTPUT.json');
const assets=fileURLToPath(new URL('../app/src/main/assets/',import.meta.url));
const files={};
for(const dir of ['', 'art', 'core'])for(const entry of fs.readdirSync(path.join(assets,dir),{withFileTypes:true})){
 const key=dir?dir+'/'+entry.name:entry.name;
 if(!entry.isFile()||!rules.presentationPath(key))continue;
 if(dir==='core'&&!['core/device-presentation.js','core/night-mode.js','core/mesh-rules.js'].includes(key))continue;
 files[key]=fs.readFileSync(path.join(assets,key)).toString('base64');
}
for(const name of ['desktop-ui.js','desktop.css'])
 files[name]=fs.readFileSync(new URL('./web/'+name,import.meta.url)).toString('base64');
if(!rules.presentationManifest(1,version,Object.keys(files)))throw Error('版本号或界面文件无效');
fs.writeFileSync(output,JSON.stringify({schema:1,version,files}));
console.log(output);
