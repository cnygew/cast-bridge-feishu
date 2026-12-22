import {randomBytes} from 'node:crypto';
import {lstat,writeFile} from 'node:fs/promises';
import {isAbsolute,join,normalize,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {pairIdentity,SDK_SILENT_LOGGER} from './src/feishu.mjs';
import {readFeishuSecret,trustedFeishuStateDir} from './src/feishu-secret.mjs';

const APP=/^cli_[a-f0-9]{16}$/i;
const CODE=/^\/pair [a-f0-9]{24}$/u;
const OWNER=/^ou_[A-Za-z0-9_-]{1,125}$/u;
const CHAT=/^oc_[A-Za-z0-9_-]{1,125}$/u;
const WAIT_FOR_CONNECTION=20_000,PAIR_TTL=600_000;
const fail=message=>new Error(message);
const validDirectory=v=>typeof v==='string'&&isAbsolute(v)&&normalize(v)===v&&!/[\x00-\x1f\x7f]/u.test(v);

export function parsePairArguments(args){
  if(!Array.isArray(args)||args.length!==4)throw fail('pair_args_invalid');
  const options=new Map();
  for(let i=0;i<args.length;i+=2){
    if(!['--app-id','--state-dir'].includes(args[i])||options.has(args[i]))
      throw fail('pair_args_invalid');
    options.set(args[i],args[i+1]);
  }
  const appId=options.get('--app-id'),stateDir=options.get('--state-dir');
  if(typeof appId!=='string'||!APP.test(appId)||!validDirectory(stateDir))
    throw fail('pair_args_invalid');
  return {appId,stateDir};
}

export async function writePairBinding(stateDir,binding){
  if(!validDirectory(stateDir)||!binding||typeof binding!=='object'||
     Object.keys(binding).sort().join(' ')!=='appId ownerOpenId p2pChatId'||
     typeof binding.appId!=='string'||!APP.test(binding.appId)||
     typeof binding.ownerOpenId!=='string'||!OWNER.test(binding.ownerOpenId)||
     typeof binding.p2pChatId!=='string'||!CHAT.test(binding.p2pChatId))
    throw fail('pair_binding_invalid');
  const {appId,ownerOpenId,p2pChatId}=binding;
  await writeFile(join(stateDir,'binding.json'),JSON.stringify({appId,ownerOpenId,p2pChatId})+'\n',
    {flag:'wx',encoding:'utf8',mode:0o600,flush:true});
}

function boundedStart(fn,signal){
  let timeout,onAbort;
  const guard=new Promise((_,reject)=>{
    timeout=setTimeout(()=>reject(fail('pair_connection_timeout')),WAIT_FOR_CONNECTION);
    onAbort=()=>reject(fail('pair_cancelled'));
    if(signal?.aborted)onAbort();
    else signal?.addEventListener('abort',onAbort,{once:true});
  });
  return Promise.race([Promise.resolve().then(fn),guard]).finally(()=>{
    clearTimeout(timeout);signal?.removeEventListener('abort',onAbort);
  });
}

/** Only this foreground command may open a temporary pairing listener. */
export async function runOwnerPairing({
  appId,appSecret,sdk,announce,signal,clock=Date.now,
  makeCode=()=>'/pair '+randomBytes(12).toString('hex')
}={}){
  if(typeof appId!=='string'||!APP.test(appId)||typeof appSecret!=='string'||
     !/^[\x21-\x7e]{8,512}$/u.test(appSecret)||typeof announce!=='function'||
     typeof clock!=='function'||typeof makeCode!=='function')throw fail('pair_args_invalid');
  signal?.throwIfAborted();
  const module=sdk??await import('@larksuiteoapi/node-sdk');
  const api=module.WSClient?module:module.default;
  if(!api?.WSClient||!api.EventDispatcher||api?.Domain?.Feishu==null||api?.AppType?.SelfBuild==null)
    throw fail('pair_sdk_unavailable');
  const code=makeCode();
  if(typeof code!=='string'||!CODE.test(code))throw fail('pair_args_invalid');
  const connectedBy=clock()+WAIT_FOR_CONNECTION;
  const ws=new api.WSClient({appId,appSecret,domain:api.Domain.Feishu,appType:api.AppType.SelfBuild,
    logger:SDK_SILENT_LOGGER,autoReconnect:false});
  let active=false,binding,deadline;
  try{
    if(typeof ws.close!=='function'||typeof ws.getConnectionStatus!=='function')
      throw fail('pair_sdk_unavailable');
    const eventDispatcher=new api.EventDispatcher({logger:SDK_SILENT_LOGGER}).register({
      'im.message.receive_v1':event=>{
        if(!active||signal?.aborted||clock()>=deadline||binding||
           ws.getConnectionStatus().state!=='connected')return;
        binding=pairIdentity(event,appId,code);
      }
    });
    await boundedStart(()=>{signal?.throwIfAborted();return ws.start({eventDispatcher});},signal);
    while(ws.getConnectionStatus().state!=='connected'){
      signal?.throwIfAborted();
      if(clock()>=connectedBy)throw fail('pair_connection_timeout');
      await delay(200,undefined,{signal});
    }
    signal?.throwIfAborted();
    deadline=clock()+PAIR_TTL;
    active=true;
    await announce(code);
    while(!binding){
      signal?.throwIfAborted();
      if(clock()>=deadline)throw fail('pair_expired');
      if(ws.getConnectionStatus().state!=='connected')throw fail('pair_disconnected');
      await delay(200,undefined,{signal});
    }
    signal?.throwIfAborted();
    return binding;
  } finally {
    active=false;
    ws.close?.({force:true});
  }
}

async function cli(){
  if(process.argv.length===3&&['--help','-h'].includes(process.argv[2])){
    console.log('node pair.mjs --app-id <App ID> --state-dir <绝对路径>');
    return;
  }
  const cancel=new AbortController(),stop=()=>cancel.abort();
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
  try{
    const {appId,stateDir}=parsePairArguments(process.argv.slice(2));
    await trustedFeishuStateDir(stateDir);
    try{await lstat(join(stateDir,'binding.json'));throw fail('pair_binding_exists');}
    catch(error){if(error?.code!=='ENOENT')throw error;}
    const appSecret=await readFeishuSecret({stateDir,signal:cancel.signal});
    const binding=await runOwnerPairing({appId,appSecret,signal:cancel.signal,announce:code=>{
      console.log('长连接已建立。设置事件并发布版本后，请在 10 分钟内把下面一行仅私发给自己的机器人。');
      console.log(code);
    }});
    cancel.signal.throwIfAborted();
    await writePairBinding(stateDir,binding);
    console.log('已保存本机私聊绑定。配对连接已关闭，未保存明文密钥或发送任务。');
  }catch(error){
    if(error?.message==='pair_binding_exists'||error?.code==='EEXIST')
      console.error('已有私聊绑定，未覆盖。');
    else console.error('配对未完成。请核对本机密钥、应用权限、长连接、发布与配对时限。没有调用模型。');
    process.exitCode=1;
  }finally{
    process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)await cli();
