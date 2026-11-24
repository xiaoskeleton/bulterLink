import {fileURLToPath} from 'node:url';
import {prepareEasyTier} from '../desktop/src/easytier-runtime.mjs';

const root=fileURLToPath(new URL('../desktop/vendor',import.meta.url));
await prepareEasyTier(root,process.argv[2]);
console.log('桌面发行包的 EasyTier 内核已就绪');
