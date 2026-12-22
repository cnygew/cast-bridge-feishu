'use strict';

// This parser accepts only the in-memory DSH v4 event protocol. It deliberately
// has no profile, transcript, ledger, filesystem or process access.
const protectedEvent = /^(?:turn\/(?:start|end)|user\/message|request\/header|assistant\/message|tool\/)/;
const MAX_EVENTS = 4096;
const asList = rows => {
  if(!rows || typeof rows[Symbol.iterator]!=='function' || typeof rows==='string')
    throw Error('native event stream unavailable');
  const out=[];
  for(const e of rows){
    if(out.length>=MAX_EVENTS || !e || typeof e.type!=='string')
      throw Error('invalid native event stream');
    out.push(e);
  }
  return out;
};
function readRows(snapshot, expect) {
  const records=asList(snapshot);
  const initial=records[0]?.type==='session' ? records.shift() : undefined;
  if(initial && (initial.id!==expect.sessionId || initial.version!==4 ||
      !expect.sameWorkspace(initial.cwd)) || records.some(e=>e.type==='session'))
    throw Error('native session mismatch');
  return records;
}
function assertFresh(snapshot, expect) {
  if(readRows(snapshot,expect).some(e=>protectedEvent.test(e.type)))
    throw Error('native session is not empty');
}
function verifiedUsage(replies) {
  let input=0,output=0;
  const fields=['inputTokens','cacheReadTokens','cacheWriteTokens','outputTokens','totalTokens'];
  for(const event of replies) {
    const u=event.data?.usage;
    if(!fields.every(k=>Number.isSafeInteger(u?.[k]) && u[k]>=0))return {};
    const thisInput=u.inputTokens+u.cacheReadTokens+u.cacheWriteTokens;
    const total=thisInput+u.outputTokens;
    if(!Number.isSafeInteger(total) || total!==u.totalTokens)return {};
    input+=thisInput;
    output+=u.outputTokens;
    if(!Number.isSafeInteger(input+output))return {};
  }
  return {inputTokens:input,outputTokens:output};
}
function collectNativeReceipt(snapshot, expect) {
  const events=readRows(snapshot,expect).filter(e=>protectedEvent.test(e.type));
  if(!events.length)return null;
  if(events[0].type!=='turn/start' || events.filter(e=>e.type==='turn/start').length!==1)
    throw Error('ambiguous native turn');
  const turn=events[0].data?.turn;
  if(!Number.isSafeInteger(turn) || turn<1 || events.some(e=>e.data?.turn!==turn &&
      (e.type!=='request/header' || e.data?.turn!==undefined)))
    throw Error('mixed native turn');
  if(events.some(e=>e.type.startsWith('tool/')))throw Error('native tool event observed');

  const users=events.filter(e=>e.type==='user/message');
  if(users.length>1)throw Error('multiple native inputs');
  if(users.length===1) {
    const d=users[0].data;
    if(d.source?.kind!=='user' || d.source.rpcId!==expect.requestId ||
        !Array.isArray(d.content) || d.content.length!==1 ||
        d.content[0]?.type!=='text' || d.content[0].text!==expect.message)
      throw Error('native input does not match');
  }

  const ends=events.filter(e=>e.type==='turn/end');
  if(!ends.length)return null;
  if(ends.length!==1 || ends[0]!==events.at(-1) || ends[0].data.reason?.kind!=='completed' ||
      users.length!==1 || events[1]!==users[0])
    throw Error('native completion is not confirmed');

  const requests=events.filter(e=>e.type==='request/header');
  if(!requests.length || events.indexOf(users[0])>=events.indexOf(requests[0]) || requests.some(e=>{
    const h=e.data.header;
    return h?.config?.provider!==expect.provider ||
      (h.config.model!==undefined && h.config.model!==expect.model) ||
      (h.tools!==undefined && (!Array.isArray(h.tools)||h.tools.length!==0));
  }))throw Error('native request route or tools mismatch');
  const replies=events.filter(e=>e.type==='assistant/message');
  if(!replies.length || events.indexOf(requests[0])>events.indexOf(replies[0]) ||
      new Set(replies.map(e=>e.data.step)).size!==replies.length || replies.some(e=>{
    const m=e.data.message;
    return e.data.interrupted===true || !Number.isSafeInteger(e.data.step) || e.data.step<0 ||
      m?.source?.provider!==expect.provider || m.source.replayState?.response?.model!==expect.model ||
      !Array.isArray(m.content) || m.content.some(b=>typeof b?.type!=='string' || /tool/i.test(b.type));
  }))throw Error('native response route or steps mismatch');

  // Private final text only. Any reasoning and intermediate message bodies stay in DSH.
  const answer=replies.at(-1).data.message.content
    .filter(b=>b.type==='text' && typeof b.text==='string').map(b=>b.text).join('\n').trim();
  if(!answer || answer.length>65536)throw Error('native response text unavailable');
  return {text:answer,model:expect.model,...verifiedUsage(replies)};
}

module.exports={assertFresh,collectNativeReceipt};
