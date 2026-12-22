import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
const {parsePairArguments,runOwnerPairing,writePairBinding}=await import('../pair.mjs');

const appId='cli_0000000000000000';
const code='/pair 000011112222333344445555';
const fakeSecret='unconnected-synthetic-credential';
const event=(message,{app=appId,chatType='p2p',user='ou_fixture_owner',chat='oc_fixture_room'}={})=>({
  app_id:app,event_id:'evt_unit_synthetic',sender:{sender_type:'user',sender_id:{open_id:user}},
  message:{chat_type:chatType,message_id:'om_fixture_pair_request',chat_id:chat,message_type:'text',content:JSON.stringify({text:message})}
});

function fake({start=()=>{}}={}){
  let handlers,records=[];
  class WSClient {
    constructor(options){records.push(['new',options.autoReconnect,options.domain,options.appType]);}
    async start({eventDispatcher}){handlers=eventDispatcher.events;records.push(['start']);return await start();}
    getConnectionStatus(){return {state:'connected'};}
    close(options){records.push(['close',options.force]);}
  }
  class EventDispatcher { register(ev){this.events=ev;return this;} }
  const sdk={WSClient,EventDispatcher,Domain:{Feishu:0},AppType:{SelfBuild:0}};
  return {sdk,records,emit:(ev)=>handlers['im.message.receive_v1'](ev)};
}

test('only explicit app and native absolute state arguments; no secret or duplicate parameter',()=>{
  const stateDir=resolve('unit-state');
  assert.deepEqual(parsePairArguments(['--app-id',appId,'--state-dir',stateDir]),{appId,stateDir});
  for(const args of [[],['--app-id',appId,'--state-dir','relative'],['--app-id','bad','--state-dir',stateDir],
    ['--app-id',appId,'--app-id',appId],['--app-id',appId,'--state-dir',stateDir,'--app-secret',fakeSecret]])
    assert.throws(()=>parsePairArguments(args),/pair_args_invalid/u);
});

test('uses one injected mainland self-built listener and binds first exact nonce in owner private chat',async()=>{
  const mock=fake();let announcements=0;
  const options={appId,appSecret:fakeSecret,sdk:mock.sdk,makeCode:()=>code,announce:async actual=>{
    announcements++;assert.equal(actual,code);
    mock.emit(event(code,{app:'cli_1111111111111111'}));
    mock.emit(event(code,{chatType:'group'}));
    mock.emit(event('/pair 000000000000000000000000'));
    mock.emit(event(code));
    mock.emit(event(code,{user:'ou_fixture_other',chat:'oc_fixture_other_room'}));
  }};
  assert.deepEqual(await runOwnerPairing(options),{appId,ownerOpenId:'ou_fixture_owner',p2pChatId:'oc_fixture_room'});
  assert.equal(announcements,1);
  assert.deepEqual(mock.records,[['new',false,0,0],['start'],['close',true]]);
});

test('late code and interrupted startup never pair; both close the listener',async()=>{
  const late=fake();let n=0;
  await assert.rejects(runOwnerPairing({appId,appSecret:fakeSecret,sdk:late.sdk,clock:()=>n,
    makeCode:()=>code,announce:()=>{n=600_001;late.emit(event(code));}}),/pair_expired/u);
  assert.deepEqual(late.records.at(-1),['close',true]);
  const stop=new AbortController(),aborted=fake({start:async()=>{stop.abort();}});
  await assert.rejects(runOwnerPairing({appId,appSecret:fakeSecret,sdk:aborted.sdk,signal:stop.signal,
    makeCode:()=>code,announce:()=>{assert.fail('interrupted session published a code');}}));
  assert.deepEqual(aborted.records.at(-1),['close',true]);
});

test('binding writes exactly three public-to-app fields, and is never replaced',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'cast-feishu-pair-test-'));
  try {
    const bound={appId,ownerOpenId:'ou_fixture_owner',p2pChatId:'oc_fixture_room'};
    await assert.rejects(writePairBinding(dir,{...bound,appSecret:fakeSecret}),/pair_binding_invalid/u);
    await writePairBinding(dir,bound);
    assert.deepEqual(JSON.parse(await readFile(join(dir,'binding.json'),'utf8')),bound);
    await assert.rejects(writePairBinding(dir,{...bound,ownerOpenId:'ou_fixture_replacement'}),{code:'EEXIST'});
    assert.deepEqual(JSON.parse(await readFile(join(dir,'binding.json'),'utf8')),bound);
  } finally {await rm(dir,{recursive:true,force:true});}
});
