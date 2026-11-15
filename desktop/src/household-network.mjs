import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import meshRules from '../../app/src/main/assets/core/mesh-rules.js';
import {lanAddresses} from './discovery.mjs';

const exec = promisify(execFile);
export const networkPauseMessage = '家庭服务已暂停，请先确认网络。';
const key = 'approved-household-network';

export async function desktopLan() {
  const localAddresses = new Set(lanAddresses());
  const interfaces = Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) =>
    addresses.filter(address => localAddresses.has(address.address)).map(address => ({...address, name})));
  if (!interfaces.length) return null;
  let selected, gateway = '';
  if (process.platform === 'win32') {
    const {stdout} = await exec('route.exe', ['PRINT', '-4'], {windowsHide:true, timeout:2500});
    const routes = stdout.split(/\r?\n/).map(line =>
      line.match(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+(?:\.\d+){3})\s+(\d+(?:\.\d+){3})\s+(\d+)\s*$/))
      .filter(Boolean).sort((a,b) => Number(a[3])-Number(b[3]));
    for (const route of routes) {
      selected = interfaces.find(address => address.address === route[2]);
      if (selected) {gateway = route[1]; break;}
    }
  } else if (process.platform === 'darwin') {
    const route = async (args) => (await exec('/sbin/route', args, {timeout:2500})).stdout;
    let output = await route(['-n','get','default']).catch(()=>'');
    selected = interfaces.find(address => address.name === output.match(/^\s*interface:\s+(\S+)/m)?.[1]);
    if (!selected) {
      selected = interfaces[0];
      output = await route(['-n','get','-ifscope',selected.name,'default']).catch(()=>'');
    }
    gateway = output.match(/^\s*gateway:\s+(\d+(?:\.\d+){3})\s*$/m)?.[1] || '';
  }
  const address = selected || interfaces[0];
  const masks = address.netmask.split('.').map(Number);
  const prefix = masks.reduce((count, byte) => count + byte.toString(2).replaceAll('0','').length, 0);
  if (!prefix) return null;
  const subnet = address.address.split('.').map((byte,i) => Number(byte)&masks[i]).join('.')+'/'+prefix;
  return {transport:'lan',subnet,gateway,ssid:''};
}

export class DesktopHouseholdNetwork {
  constructor(node, read = desktopLan) {
    this.node = node;
    this.read = read;
    this.saved = node.store.meta(key,{});
    this.status = {phase:'checking',revision:0};
    this.queue = Promise.resolve();
  }
  get blocked() {return this.status.phase !== 'ready';}
  enqueue(task) {
    const result = this.queue.then(task);
    this.queue = result.catch(()=>{});
    return result;
  }
  watch() {
    this.timer = setInterval(()=>{
      if (this.polling) return;
      this.polling = true;
      this.enqueue(()=>this.refresh()).catch(e=>this.node.log('household_network',e.message))
        .finally(()=>{this.polling=false;});
    },1000);
    this.timer.unref();
  }
  start(options) {
    return this.enqueue(async()=>{this.desired=options;return this.refresh();});
  }
  stop() {
    return this.enqueue(async()=>{this.desired=null;return this.node.stop();});
  }
  close() {clearInterval(this.timer);this.closed=true;return this.queue;}
  confirm(input) {return this.enqueue(()=>this.refresh(input));}
  async refresh(input) {
    const current = await Promise.resolve().then(()=>this.read()).catch(()=>null);
    return this.applyCurrent(current,input);
  }
  async applyCurrent(current,input) {
    const previous = this.status;
    if (this.closed) return {running:false};
    const {approved=null,repairing=false,held=false} = this.saved;
    if (input && (!['change','repair'].includes(input.decision) ||
        !['confirm','repair'].includes(previous.phase) || previous.revision!==input.revision ||
        JSON.stringify(previous.current)!==JSON.stringify(current))) {
      await this.applyCurrent(current);
      throw Error('网络又发生了变化，请重新确认。');
    }
    if (input?.decision==='change' && !current) throw Error('当前网络没有可用的局域网 IPv4 地址。');
    const policy = this.node.private.setupRequired || this.node.membership.status().removed
      ? {phase:'ready',approved,repairing} : meshRules.networkEnvironment(approved,current,repairing,input?.decision,held);
    const saved = {approved:policy.approved,repairing:policy.repairing,held:policy.phase!=='ready'};
    if (JSON.stringify(this.saved)!==JSON.stringify(saved)) {
      this.node.store.setMeta(key,saved);
      this.saved=saved;
    }
    const changed = previous.phase!==policy.phase || JSON.stringify(previous.current)!==JSON.stringify(current) ||
      JSON.stringify(previous.approved)!==JSON.stringify(saved.approved);
    if (changed) this.status = {phase:policy.phase,revision:previous.revision+1,approved:saved.approved,current};
    if (this.blocked) {
      if (changed) this.node.emit({type:'network_environment'});
      if (this.node.running) {
        await this.node.stop();
        for (const peer of this.node.mesh.peers.values()) peer.trusted=false;
      }
      return {running:false,network_environment:this.status};
    }
    if (input?.decision==='change' && approved && JSON.stringify(approved)!==JSON.stringify(saved.approved)) {
      this.node.mesh.peers.clear();
      this.node.mesh.savePeers();
    }
    let result={running:this.node.running};
    if (this.desired && !this.node.running) result=await this.node.start({...this.desired,networkApproved:true});
    if (changed) this.node.emit({type:'network_environment'});
    return result;
  }
}
