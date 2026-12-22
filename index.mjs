import {lstat,mkdir,readFile,readdir,realpath} from 'node:fs/promises';
import {win32 as path} from 'node:path';
import {trustedFeishuStateDir,readFeishuSecret} from './src/feishu-secret.mjs';
import {createFeishuDsh} from './src/dsh-desktop.mjs';
import {createFeishuTransport} from './src/feishu.mjs';
import {createPrivateFlow} from './src/private-flow.mjs';

export const name='cast-bridge-feishu-desktop-private';
export const inject=['profileContext','sessionController','agents','tools'];

const appIdOk=p=>typeof p==='string'&&/^cli_[0-9a-f]{16}$/iu.test(p);
const safeId=(s,prefix)=>typeof s==='string'&&s.startsWith(prefix)&&/^[A-Za-z0-9_-]{4,128}$/u.test(s);
const normal=p=>p.replace(/^\\\\\?\\/u,'').toLowerCase();
const same=(x,y)=>normal(x)===normal(y);
const expectedKeys=new Set(['enabled','appId','stateDir']);
const NOOP=async()=>{};
const disabled=()=>Object.freeze({ready:Promise.resolve(Object.freeze({status:'disabled'})),stop:NOOP});
const hardFailure=()=>new Error('desktop_configuration_unverified');

async function checkFile(target,max,optional=false){
  let st;
  try{st=await lstat(target);}catch(e){if(optional&&e.code==='ENOENT')return false;throw hardFailure();}
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>max||!same(await realpath(target),target))throw hardFailure();
  return true;
}
export async function inspectBinding({appId,stateDir}={}) {
  if(!appIdOk(appId))throw hardFailure();
  const root=await trustedFeishuStateDir(stateDir);
  const file=path.join(root,'binding.json');
  await checkFile(file,1024);
  let doc;
  try{doc=JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/u,''));}catch{throw hardFailure();}
  if(!doc||typeof doc!=='object'||Array.isArray(doc)||
    Object.keys(doc).some(k=>!['appId','ownerOpenId','p2pChatId'].includes(k))||
    doc.appId!==appId||!safeId(doc.ownerOpenId,'ou_')||!safeId(doc.p2pChatId,'oc_'))throw hardFailure();
  return Object.freeze({appId,ownerOpenId:doc.ownerOpenId,p2pChatId:doc.p2pChatId,stateDir:root});
}
async function workspaceFor(stateDir) {
  const workspace=path.join(stateDir,'workspace-v1');
  try{await mkdir(workspace,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw hardFailure();}
  const checked=await trustedFeishuStateDir(workspace);
  if((await readdir(checked)).length)throw hardFailure();
  return checked;
}
function nativeAvailable(ctx) {
  return typeof ctx?.get==='function'&&ctx.get('profileContext')?.name==='desktop'&&
    typeof ctx?.effect==='function'&&typeof ctx?.sessionController?.create==='function'&&
    typeof ctx?.sessionController?.prompt==='function'&&typeof ctx?.agents?.get==='function'&&
    typeof ctx?.tools?.definitions==='function';
}
function localLog(ctx,kind,message){
  try{ctx.logger?.[kind]?.(message);}catch{}
}

/** Both the mounted Cordis entry and tests use this factory; runtime injection is not configuration. */
export function createDesktopPlugin({sdk,readSecret=readFeishuSecret,now=Date.now,timeoutMs=120_000,pollMs=300}={}){
  return function apply(ctx, config={}){
    if(config?.enabled!==true)return disabled();
    const abort=new AbortController();
    let flow,transport,stopping;
    const stop=()=>{
      if(stopping)return stopping;
      abort.abort();
      flow?.close();
      stopping=Promise.resolve().then(()=>transport?.stop()).catch(()=>{});
      return stopping;
    };
    if(!nativeAvailable(ctx)||Number(process.versions.node.split('.')[0])<24||
      Object.keys(config).some(key=>!expectedKeys.has(key))||typeof readSecret!=='function'){
      return Object.freeze({ready:Promise.resolve(Object.freeze({status:'blocked',code:'native_desktop_unavailable'})),stop});
    }
    ctx.effect(()=>()=>{void stop();});
    const ready=(async()=>{
      try{
        const binding=await inspectBinding(config);
        abort.signal.throwIfAborted();
        const workspace=await workspaceFor(binding.stateDir);
        await checkFile(path.join(binding.stateDir,'private-v1.sqlite'),64*1024*1024,true);
        const execute=createFeishuDsh(ctx,abort.signal,{workspace,timeoutMs,pollMs});
        const appSecret=await readSecret({stateDir:binding.stateDir,signal:abort.signal});
        abort.signal.throwIfAborted();
        if(typeof appSecret!=='string'||!/^[\x21-\x7e]{8,512}$/u.test(appSecret))throw hardFailure();
        flow=createPrivateFlow({binding,stateDir:binding.stateDir,workspace,execute,signal:abort.signal,now,
          reply:(id,text)=>transport.reply(id,text),onDiagnostic:code=>{
            if(code==='feishu_delivery_unconfirmed')localLog(ctx,'warn','Cast Bridge Feishu delivery unconfirmed; no automatic retry.');
          }});
        transport=createFeishuTransport({appId:binding.appId,appSecret,ownerOpenId:binding.ownerOpenId,
          p2pChatId:binding.p2pChatId,includeReplyParent:true,returnReplyReceipt:true,includeTextPosts:false,
          onMessage:flow.onMessage,onError:()=>localLog(ctx,'warn','Cast Bridge Feishu transport unavailable; no automatic retry.'),sdk});
        await transport.start();
        abort.signal.throwIfAborted();
        localLog(ctx,'info','Cast Bridge Feishu private desktop ready.');
        return Object.freeze({status:'ready'});
      }catch{
        const stopped=abort.signal.aborted;
        await stop();
        if(!stopped)localLog(ctx,'warn','Cast Bridge private desktop unavailable. Check DSH, state, pairing and Feishu permissions.');
        return Object.freeze({status:'blocked',code:stopped?'stopped':'setup_unverified'});
      }
    })();
    return Object.freeze({ready,stop});
  };
}

export const apply=createDesktopPlugin();
