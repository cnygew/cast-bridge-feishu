import {win32} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import receipt from './dsh-receipt.cjs';

const DESKTOP_PROVIDER='deepseek-account';
const DESKTOP_MODEL='deepseek-flash';
const SESSION_ID=/^session-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const TASK_UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const NAME=/^[a-z][a-z0-9-]{0,63}$/;

// Paths are setup-time values from the trusted local mount; do not accept UNC,
// device paths, drive-relative roots, streams, or traversal from an inbound task.
function localWorkspace(p) {
  return typeof p==='string' && /^[a-z]:[\\/]/i.test(p) && p.length>3 &&
    !/[:\x00-\x1f]/.test(p.slice(2)) &&
    p.slice(3).split(/[\\/]/).filter(Boolean).every(x=>x!=='.' && x!=='..' && !/[.\s]$/.test(x));
}
function isDesktop(host) {
  return typeof host?.get==='function' && host.get('profileContext')?.name==='desktop';
}
function bounded(operation,stop) {
  stop.throwIfAborted();
  let aborted;
  const cancelled=new Promise((_,reject)=>{
    aborted=()=>reject(stop.reason);
    stop.addEventListener('abort',aborted,{once:true});
  });
  return Promise.race([Promise.resolve().then(()=>{
    stop.throwIfAborted();
    return operation();
  }),cancelled]).finally(()=>stop.removeEventListener('abort',aborted));
}
function error(message,code) {
  return Object.assign(new Error(message),{code});
}

export function createFeishuDsh(host,signal,{workspace,preset='cast-feishu-desktop-empty',
    projectId='cast',timeoutMs=120000,pollMs=300}={}) {
  if(!isDesktop(host) || typeof host.sessionController?.create!=='function' ||
      typeof host.sessionController.prompt!=='function' || typeof host.agents?.get!=='function' ||
      typeof host.tools?.definitions!=='function')
    throw error('Compatible native desktop host required','native_dsh_unavailable');
  if(!localWorkspace(workspace) || typeof preset!=='string' || !NAME.test(preset) ||
      typeof projectId!=='string' || !NAME.test(projectId) ||
      !Number.isInteger(timeoutMs) || timeoutMs<10 || timeoutMs>120000 ||
      !Number.isInteger(pollMs) || pollMs<1 || pollMs>1000 ||
      (signal!==undefined && !(signal instanceof AbortSignal)))
    throw error('Trusted local workspace and preset required','native_dsh_invalid_scope');
  const controller=host.sessionController;
  const sameWorkspace=p=>localWorkspace(p) && win32.relative(workspace,p)==='';

  return async function execute({taskId,project,text,expectedModel,stepSignal}={}) {
    if(!isDesktop(host) || project?.id!==projectId || !sameWorkspace(project.cwd) ||
        typeof taskId!=='string' || !TASK_UUID.test(taskId) || typeof text!=='string' || !text.trim() || text.length>4096 ||
        (expectedModel!==undefined && expectedModel!==DESKTOP_MODEL) ||
        (stepSignal!==undefined && !(stepSignal instanceof AbortSignal)))
      throw error('Invalid native DSH task scope','native_dsh_invalid_scope');
    const stop=AbortSignal.any([AbortSignal.timeout(timeoutMs),...[signal,stepSignal].filter(Boolean)]);
    const requestId=taskId.replaceAll('-','');
    const message='[Feishu '+requestId+']\n'+text;
    let attempted=false;
    try {
      const fresh=await bounded(()=>controller.create({cwd:workspace,agentPreset:preset}),stop);
      if(!SESSION_ID.test(fresh?.sessionId??'') || fresh.agentPreset!==preset)
        throw Error('native preset is unverified');
      const sessionId=fresh.sessionId, agent=host.agents.get(sessionId);
      const session=agent?.session, header=session?.header;
      if(agent?.id!==sessionId || header?.id!==sessionId || header.version!==4 ||
          !sameWorkspace(header.cwd) || typeof session.snapshotEvents!=='function' ||
          typeof agent.ctx?.tools?.restrict!=='function' || typeof agent.model?.current!=='function')
        throw Error('incompatible native session shape');
      const expect={sessionId,sameWorkspace,requestId,message,provider:DESKTOP_PROVIDER,model:DESKTOP_MODEL};
      receipt.assertFresh(session.snapshotEvents(0),expect);

      // An empty preset can still inherit tools. Restrict the actual agent scope
      // and require the host's visibility API to independently report none.
      await bounded(()=>agent.ctx.tools.restrict({allow:[]}),stop);
      const defs=await bounded(()=>host.tools.definitions(agent),stop);
      if(!Array.isArray(defs)||defs.length!==0)throw Error('native tool isolation is not verified');
      const route=agent.model.current();
      if(route?.provider!==DESKTOP_PROVIDER || route.model!==DESKTOP_MODEL)
        throw Error('native model is not the pinned route');
      if(!isDesktop(host))throw Error('native profile changed');
      receipt.assertFresh(session.snapshotEvents(0),expect);

      const submitted=await bounded(()=>{
        attempted=true; // even a rejected or timed-out submission may have reached the host
        return controller.prompt({sessionId,requestId,mode:'queue',
          content:[{type:'text',text:message}]},stop);
      },stop);
      if(submitted?.accepted!==true)throw Error('native submission is unconfirmed');
      while(true) {
        stop.throwIfAborted();
        const result=receipt.collectNativeReceipt(session.snapshotEvents(0),expect);
        if(result)return result;
        await delay(pollMs,undefined,{signal:stop});
      }
    } catch {
      throw attempted ?
        error('Native desktop result not verified. No retry.','native_dsh_outcome_unknown') :
        error('Native desktop checks did not pass. No prompt was submitted.','native_dsh_not_submitted');
    }
  };
}
