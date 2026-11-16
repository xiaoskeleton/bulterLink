import {mkdirSync} from 'node:fs';

mkdirSync(new URL('../data/tests/',import.meta.url),{recursive:true});
mkdirSync(new URL('../../test-results/',import.meta.url),{recursive:true});
