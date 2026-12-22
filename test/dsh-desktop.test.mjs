import test from 'node:test';
import assert from 'node:assert/strict';

const lib=await import('../src/dsh-desktop.mjs').catch(e=>{
  if(e.code==='ERR_MODULE_NOT_FOUND'&&e.url?.endsWith('/src/dsh-desktop.mjs'))return {};
  throw e;
});
const {createFeishuDsh}=lib;
test('exports a standalone native desktop adapter without the Cast Board parent',()=>{
  assert.equal(typeof createFeishuDsh,'function');
});
const scenario=(name,fn)=>test(name,{skip:!createFeishuDsh},fn);

const WORKSPACE='C:\\Owner-approved\\Bridge';
const TASK='aaebed9c-237b-4bd9-a8bf-8cd447292fa1';
const REQUEST='aaebed9c237b4bd9a8bf8cd447292fa1';
const SESSION='session-63c9aff0-2243-4759-b737-ae0867242202';
const PROVIDER='deepseek-account', MODEL='deepseek-flash';
const BODY='Please summarize the quoted test note.';
const QUOTED='[Feishu '+REQUEST+']\n'+BODY;

const make=({profile='desktop', provider=PROVIDER, model=MODEL, definitions=[],
  mutation, sessionId=SESSION, cwd=WORKSPACE, preset='private-empty-fixture',
  headerVersion=4, baseline=[], accepted=true, delay=false, restrictError=false}={})=>{
  const calls=[];const rows=[...baseline];let response;
  const trace=(type,data={})=>({type,time:rows.length+1,data:{turn:12,...data}});
  const header={id:SESSION,cwd,version:headerVersion};
  const agent={id:SESSION,session:{header,snapshotEvents(){
    if(delay&&response){rows.push(...response);response=null;return [];}
    return rows;
  }},ctx:{tools:{restrict(v){calls.push(['restrict',v]);if(restrictError)throw Error('fixture');}}},
  model:{current:()=>({provider,model})}};
  const host={get:n=>n==='profileContext'?{name:profile}:undefined,agents:new Map([[SESSION,agent]]),
    tools:{definitions(a){assert.equal(a,agent);calls.push(['definitions']);return definitions;}},
    sessionController:{
      create(args){calls.push(['create',args]);return {sessionId,agentPreset:preset};},
      prompt(args,signal){
        calls.push(['prompt',args,Boolean(signal)]);
        if(!accepted)return {accepted:false};
        const payload=[trace('turn/start'),
          trace('user/message',{source:{kind:'user',rpcId:args.requestId},content:args.content}),
          trace('request/header',{header:{config:{provider:PROVIDER,model:MODEL}}}),
          trace('assistant/message',{step:1,usage:{inputTokens:16,outputTokens:4,
            cacheReadTokens:8,cacheWriteTokens:2,totalTokens:30},message:{source:{provider:PROVIDER,
              replayState:{response:{model:MODEL}}},content:[{type:'text',text:'A test summary.'}]}}),
          trace('turn/end',{reason:{kind:'completed'}})];
        if(mutation)mutation(payload);
        if(delay)response=payload;else rows.push(...payload);
        return {accepted:true};
      }
    }};
  const opts={workspace:WORKSPACE,preset:'private-empty-fixture',projectId:'sample',
    timeoutMs:55,pollMs:2};
  const args={taskId:TASK,project:{id:'sample',cwd:WORKSPACE},text:BODY};
  return {host,opts,args,calls};
};
const sent=f=>f.calls.filter(x=>x[0]==='prompt').length;

scenario('fresh isolated session has one exact prompted turn and verified usage including cache',async()=>{
  const f=make({delay:true});
  const r=await createFeishuDsh(f.host,new AbortController().signal,f.opts)(f.args);
  assert.deepEqual(r,{text:'A test summary.',model:MODEL,inputTokens:26,outputTokens:4});
  assert.deepEqual(f.calls,[
    ['create',{cwd:WORKSPACE,agentPreset:'private-empty-fixture'}],
    ['restrict',{allow:[]}],['definitions'],
    ['prompt',{sessionId:SESSION,requestId:REQUEST,mode:'queue',content:[{type:'text',text:QUOTED}]},true],
  ]);
});

scenario('refuses a non-desktop host and non-local or mismatched workspace without any call',async()=>{
  const other=make({profile:'web'});
  assert.throws(()=>createFeishuDsh(other.host,undefined,other.opts),/desktop/i);
  const f=make();
  for(const workspace of ['relative','\\\\server\\share','C:\\Owner-approved\\..\\else']) {
    assert.throws(()=>createFeishuDsh(f.host,undefined,{...f.opts,workspace}),/workspace/i);
  }
  const run=createFeishuDsh(f.host,undefined,f.opts);
  await assert.rejects(run({...f.args,project:{...f.args.project,cwd:'D:\\Other'}}));
  await assert.rejects(run({...f.args,expectedModel:'another-model'}));
  assert.equal(f.calls.length,0);
});

scenario('never submits if tool restrictions cannot be verified even when definitions look empty',async()=>{
  for(const rule of [{definitions:[{name:'terminal'}]},{definitions:{}},{restrictError:true}]){
    const f=make(rule);
    await assert.rejects(createFeishuDsh(f.host,undefined,f.opts)(f.args));
    assert.equal(sent(f),0);
  }
});

scenario('never submits to unknown provider/model, wrong preset, other cwd, old v4 format or occupied session',async()=>{
  for(const rule of [{provider:'other-account'},{model:'other'},
    {preset:'wrong-preset'},{cwd:'D:\\Other'},{headerVersion:3},
    {baseline:[{type:'turn/start',data:{turn:1}}]}]){
    const f=make(rule);
    await assert.rejects(createFeishuDsh(f.host,undefined,f.opts)(f.args));
    assert.equal(sent(f),0);
  }
});

scenario('rejects unexpected provider, changed response model, tool call, duplicate or changed input',async()=>{
  for(const mutation of [
    a=>{a[2].data.header.config.provider='other';},
    a=>{a[3].data.message.source.replayState.response.model='other';},
    a=>a.splice(4,0,{type:'tool/call',data:{turn:12}}),
    a=>a.splice(2,0,a[1]),
    a=>{a[1].data.content=[{type:'text',text:'do not use'}];},
  ]){
    const f=make({mutation});
    await assert.rejects(createFeishuDsh(f.host,undefined,f.opts)(f.args));
    assert.equal(sent(f),1);
  }
});

scenario('unknown native usage is omitted rather than invented',async()=>{
  const f=make({mutation:a=>{a[3].data.usage.totalTokens=999;}});
  assert.deepEqual(await createFeishuDsh(f.host,undefined,f.opts)(f.args),
    {text:'A test summary.',model:MODEL});
});

scenario('aborted, unsuccessfully submitted, or terminal-without-receipt never retries',async()=>{
  const abort=new AbortController();abort.abort();
  const early=make();
  await assert.rejects(createFeishuDsh(early.host,abort.signal,early.opts)(early.args));
  assert.equal(early.calls.length,0);
  for(const opts of [{accepted:false},{mutation:a=>{a.splice(3);}},{mutation:a=>{a[4].data.reason.kind='error';}}]){
    const f=make(opts);
    await assert.rejects(createFeishuDsh(f.host,undefined,f.opts)(f.args));
    assert.equal(sent(f),1);
  }
});
