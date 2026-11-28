import {readFileSync} from 'node:fs';
const messages=JSON.parse(readFileSync(new URL('../../app/src/main/assets/core/camera-offline-messages.json',import.meta.url),'utf8'));
export function cameraOffline(error){
 const message=String(error??'').toLowerCase();
 return messages.some(fragment=>message.includes(fragment));
}
