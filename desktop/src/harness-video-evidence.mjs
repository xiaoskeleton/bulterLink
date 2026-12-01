import {readFileSync} from 'node:fs';
import path from 'node:path';
import {windowPreview} from './video-tools.mjs';

const pageSize = 9;

export const videoBatchFramesTool = {type:'function',function:{
 name:'read_video_batch_frames',
 description:'按时间读取当前视频分析任务保存在本地的关键帧。从 start_frame=1 开始，按返回的 next_frame 继续，直到为 null。每页图片按从左到右、从上到下对应 available 帧。',
 parameters:{type:'object',properties:{start_frame:{type:'integer',minimum:1}},required:['start_frame'],additionalProperties:false}
}};

export class VideoBatchEvidence {
 constructor(project, directory, tiles) {
  this.project = project;
  this.directory = directory;
  this.tiles = tiles;
  this.readThrough = 0;
  this.unavailable = new Set();
 }

 get nextFrame() {
  return this.readThrough < this.tiles.length ? this.readThrough + 1 : null;
 }

 async read({start_frame: start}) {
  if (!Number.isSafeInteger(start) || start < 1 || start > this.tiles.length || start > this.readThrough + 1)
   throw Error('请从上次返回的 next_frame 顺序读取当前批次');
  const page = this.tiles.slice(start - 1, start - 1 + pageSize);
  const images = [];
  const frames = page.map(tile => {
   const row = {frame_no:tile.index,camera:tile.camera,window_id:tile.window_id,at_ms:tile.at,status:'unavailable'};
   if (!/^[\w.-]+\.jpg$/i.test(tile.original)) return row;
   try {
    images.push(readFileSync(path.join(this.directory,tile.original)));
    row.status = 'available';
   } catch (error) {
    if (error.code !== 'ENOENT') throw error;
   }
   return row;
  });
  const montage = images.length ? await windowPreview(this.project,images) : null;
  for (const frame of frames) {
   if (frame.status === 'unavailable') this.unavailable.add(frame.frame_no);
   else this.unavailable.delete(frame.frame_no);
  }
  this.readThrough = Math.max(this.readThrough,page.at(-1).index);
  return {
   data:{frames,next_frame:this.nextFrame},
   images:montage ? ['data:image/jpeg;base64,'+montage.toString('base64')] : []
  };
 }
}
