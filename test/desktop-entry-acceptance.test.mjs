import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {lstatSync,mkdirSync,mkdtempSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {createDesktopPlugin,inject,name} from '../index.mjs';

const appId='cli_0123456789abcdef';
const ownerOpenId='ou_demo_owner_v01';
const p2pChatId='oc_demo_room_v01';
const question='离线样例：请用一句话说明合成文档中的当天安排。';
const answer='合成回执：先核对输入，再整理当天的两项安排。';
const model='deepseek-flash';
const goodProvider='deepseek-account';

async function exercise(t,{
 enabled=true,provider=goodProvider,profile='desktop',remainingTools=false,
 crossChatReply=false,reportedTool=false,
}={}){
 // DOS names and Win32 extended names refer to the same verified temp directory.
 const withoutDriveDevicePrefix=value=>value.startsWith('\\\\?\\')?value.slice(4):value;
 const canonicalTemp=withoutDriveDevicePrefix(realpathSync(tmpdir()));
 const stateDir=withoutDriveDevicePrefix(realpathSync(mkdtempSync(join(canonicalTemp,'cast-v01-desktop-qa-'))));
 const workspace=join(stateDir,'workspace-v1');
 mkdirSync(workspace);
 writeFileSync(join(stateDir,'binding.json'),JSON.stringify({appId,ownerOpenId,p2pChatId}),{flag:'wx',mode:0o600});
 const replies=[],nativeCalls=[],nativeCreates=[],restrictions=[],logs=[],callbacks=[];
 const sdkStats={constructed:0,started:0,closed:0,readSecret:0};
 const agents=new Map();
 let mounted,handler,seq=0,now=Date.now();
 t.after(async()=>{
  try{await mounted?.stop();}finally{
   if(dirname(stateDir)===canonicalTemp&&basename(stateDir).startsWith('cast-v01-desktop-qa-')&&!lstatSync(stateDir).isSymbolicLink()){
    rmSync(stateDir,{recursive:true,force:true});
   }
  }
 });
 class Client {
  constructor(){
   sdkStats.constructed++;
   this.im={v1:{message:{reply:async args=>{
    const id='om_v01_demo_bot_'+(replies.length+1);
    const parent=args.path.message_id;
    const text=JSON.parse(args.data.content).text;
    assert.equal(args.data.msg_type,'text');
    replies.push({id,parent,text});
    return {code:0,data:{message_id:id,parent_id:parent,
      chat_id:crossChatReply&&replies.length===1?'oc_fixture_wrong_room':p2pChatId}};
   }}}};
  }
 }
 class WSClient{
  async start({eventDispatcher}){
   sdkStats.started++;
   handler=eventDispatcher.events['im.message.receive_v1'];
  }
  getConnectionStatus(){return {state:'connected'};}
  close(){sdkStats.closed++;}
 }
 class EventDispatcher{register(events){this.events=events;return this;}}
 const sdk={Client,WSClient,EventDispatcher,Domain:{Feishu:0},AppType:{SelfBuild:0}};
 const ctx={
  get(key){return key==='profileContext'?{name:profile}:undefined;},
  effect(fn){const cleanup=fn();callbacks.push(cleanup);return cleanup;},
  logger:{warn(...items){logs.push(['warn',...items]);},info(...items){logs.push(['info',...items]);},
          error(...items){logs.push(['error',...items]);},debug(...items){logs.push(['debug',...items]);}},
  agents,
  tools:{
   definitions(a){
    assert.ok(restrictions.includes(a.id),'the actual adapter must restrict tools before reading their definitions');
    return remainingTools?[{name:'synthetic_remaining_tool'}]:[];
   },
  },
  sessionController:{
   create({cwd,agentPreset}){
    nativeCreates.push({cwd,agentPreset});
    assert.equal(agentPreset,'cast-feishu-desktop-empty');
    assert.equal(realpathSync(cwd),realpathSync(workspace),'native workspace has to stay at the dedicated local directory');
    const sessionId='session-'+randomUUID();
    const rows=[];
    const a={id:sessionId,model:{current:()=>({provider,model})},
      session:{header:{id:sessionId,cwd,version:4},snapshotEvents:()=>rows},
      ctx:{tools:{restrict(rule){assert.deepEqual(rule,{allow:[]});restrictions.push(sessionId);}}},
      rows};
    agents.set(sessionId,a);
    return {sessionId,agentPreset};
   },
   prompt({sessionId,requestId,mode,content}){
    assert.ok(restrictions.includes(sessionId));
    assert.equal(mode,'queue');
    assert.equal(content.length,1);
    assert.equal(content[0].type,'text');
    nativeCalls.push({sessionId,requestId,content});
    const a=agents.get(sessionId);
    const emit=(type,data)=>a.rows.push({type,time:a.rows.length+10,data:{turn:1,...data}});
    emit('turn/start',{});
    emit('user/message',{source:{kind:'user',rpcId:requestId},content});
    emit('request/header',{header:{config:{provider,model}}});
    if(reportedTool)emit('tool/call',{step:1,name:'synthetic_reported_tool'});
    emit('assistant/message',{step:1,message:{source:{provider,replayState:{response:{model}}},
      content:[{type:'text',text:answer}]},usage:{inputTokens:12,outputTokens:5,cacheReadTokens:3,cacheWriteTokens:0,totalTokens:20}});
    emit('turn/end',{reason:{kind:'completed'}});
    return {accepted:true};
   },
  },
 };
 const apply=createDesktopPlugin({sdk,readSecret:async()=>{sdkStats.readSecret++;return 'synthetic-not-a-secret';},
   now:()=>now,timeoutMs:2500,pollMs:30});
 mounted=apply(ctx,{...(enabled?{enabled:true}:{}),appId,stateDir});
 assert.equal(typeof mounted?.ready?.then,'function');
 assert.equal(typeof mounted?.stop,'function');
 const ready=await mounted.ready;
 if(enabled&&profile==='desktop'){
  assert.equal(ready.status,'ready');
  assert.equal(typeof handler,'function');
  assert.equal(sdkStats.readSecret,1);
 }
 function event(text,{sender=ownerOpenId,chat=p2pChatId,chatType='p2p',parent,rootId,kind='text',application=appId}={}){
  const n=++seq;
  return {schema:'2.0',app_id:application,event_id:'ev_v01_demo_'+n,
   sender:{sender_type:'user',sender_id:{open_id:sender}},
   message:{message_id:'om_v01_demo_user_'+n,chat_id:chat,chat_type:chatType,message_type:kind,
    ...(parent?{parent_id:parent}:{}),...(rootId?{root_id:rootId}:{}),
    content:JSON.stringify(kind==='post'?{title:'',content:[[{tag:'text',text}]]}:{text})}};
 }
 async function deliver(e){await handler?.(e);return e;}
 async function send(text,option){return await deliver(event(text,option));}
 async function waitFor(find,label){
  for(let n=0;n<160;n++){const x=find();if(x)return x;await delay(12);}
  assert.fail(label+'; synthetic reply count '+replies.length);
 }
 const quiet=async()=>{await delay(45);};
 const replyTo=async(e,match=()=>true)=>await waitFor(
  ()=>replies.find(x=>x.parent===e.message.message_id&&match(x.text)),'missing synthetic reply for '+e.message.message_id);
 const challenge=async(text=question)=>{
  const source=await send('/ask '+text);
  const preview=await replyTo(source,x=>x.includes(text)&&x.includes('确认'));
  assert.equal(nativeCalls.length,0);
  assert.equal(nativeCreates.length,0);
  return {source,preview};
 };
 const stateFiles=()=>readdirSync(stateDir,{recursive:true});
 return {mounted,ready,event,deliver,send,replyTo,waitFor,challenge,quiet,sdkStats,replies,nativeCalls,nativeCreates,
   restrictions,logs,callbacks,stateFiles,advance:ms=>{now+=ms;}};
}

test('release Cordis apply is off by default and rejects non-desktop contexts without reaching Feishu',async t=>{
 assert.equal(name,'cast-bridge-feishu-desktop-private');
 assert.deepEqual(inject,['profileContext','sessionController','agents','tools']);
 const disabled=await exercise(t,{enabled:false});
 assert.equal(disabled.ready.status,'disabled');
 assert.equal(disabled.sdkStats.readSecret,0);
 assert.equal(disabled.sdkStats.constructed,0);
 const wrong=await exercise(t,{profile:'web'});
 assert.equal(wrong.ready.status,'blocked');
 assert.equal(wrong.sdkStats.constructed,0);
 assert.equal(wrong.nativeCreates.length,0);
});

test('Cordis entry and real Feishu transport require one exact bound owner quote, then native verification and a same-chat reply',async t=>{
 const f=await exercise(t);
 const {source,preview}=await f.challenge();
 await f.send('确认');
 await f.send('确认',{rootId:preview.id});
 await f.send('确认',{parent:preview.id,sender:'ou_demo_not_owner'});
 await f.send('确认',{parent:preview.id,chat:'oc_demo_other_room'});
 await f.send('确认',{parent:preview.id,chatType:'group'});
 await f.send('确认',{parent:preview.id,kind:'post'});
 await f.send('确认',{parent:preview.id,application:'cli_1111111111111111'});
 await f.send('确认并处理别的问题',{parent:preview.id});
 await f.deliver({...source,event_id:'ev_v01_demo_edit',message:{...source.message,
  content:JSON.stringify({text:'/ask 合成的编辑后文本不应覆盖已确认内容。'})}});
 await f.quiet();
 assert.equal(f.nativeCreates.length,0);
 const approval=f.event('确认',{parent:preview.id});
 const sibling=f.event('确认',{parent:preview.id});
 await Promise.all([f.deliver(approval),f.deliver(sibling)]);
 const final=await f.waitFor(()=>f.replies.find(x=>x.text.includes(answer)),'no verified native result forwarded');
 assert.ok([approval.message.message_id,sibling.message.message_id].includes(final.parent));
 assert.ok(f.replies.some(x=>x.parent===final.parent&&x.id!==final.id&&/已确认|处理中|正在|开始/u.test(x.text)),
  'the exact approval message should receive a short progress reply before the terminal reply');
 assert.match(final.text,/deepseek-flash/);
 assert.match(final.text,/20\s*Token|15[^\r\n]{0,36}5/iu);
 assert.equal(f.nativeCreates.length,1);
 assert.equal(f.nativeCalls.length,1);
 assert.equal(f.restrictions.length,1);
 assert.equal(f.nativeCalls[0].content[0].text.split(/\r?\n/).at(-1),question);
 await f.deliver(approval);
 await f.deliver(source);
 await f.send('确认',{parent:preview.id});
 await f.quiet();
 assert.equal(f.nativeCalls.length,1);
 assert.equal(f.replies.filter(x=>x.text.includes(answer)).length,1);
 assert.ok(!f.stateFiles().some(x=>/agent[-_]cast|ledger\.jsonl|ledger\.sqlite|snapshot\.json|cast[_-]record/i.test(x)),
  'native reply must not create formal agent-cast/board accounting files');
});

test('wrong SDK reply binding, cancellation and expired approval each keep native work at zero',async t=>{
 const cross=await exercise(t,{crossChatReply:true});
 const {preview:wrong}=await cross.challenge();
 await cross.send('确认',{parent:wrong.id});
 await cross.quiet();
 assert.equal(cross.nativeCreates.length,0);

 for(const choice of ['cancel','expired']){
  const f=await exercise(t);
  const {preview}=await f.challenge();
  if(choice==='expired')f.advance(301000);
  const changed=await f.send(choice==='cancel'?'取消':'确认',{parent:preview.id});
  await f.replyTo(changed);
  await f.send('确认',{parent:preview.id});
  await f.quiet();
  assert.equal(f.nativeCreates.length,0);
  assert.equal(f.nativeCalls.length,0);
 }
});

test('wrong native provider or residual tool definitions prevent submission; tool-like receipt prevents delivery and retry',async t=>{
 for(const options of [{provider:'deepseek-official'},{remainingTools:true},{reportedTool:true}]){
  const f=await exercise(t,options);
  const {preview}=await f.challenge();
  const approve=await f.send('确认',{parent:preview.id});
  await f.replyTo(approve,x=>/失败|拒绝|未运行|未提交|不重试|不可用|结果未知|无法|未确认|没有/u.test(x)&&!x.includes(answer));
  assert.equal(f.nativeCreates.length,1);
  assert.equal(f.nativeCalls.length,options.reportedTool?1:0);
  assert.ok(!f.replies.some(x=>x.text.includes(answer)));
  await f.deliver(approve);
  await f.send('确认',{parent:preview.id});
  await f.quiet();
  assert.equal(f.nativeCalls.length,options.reportedTool?1:0);
 }
});

test('Cordis teardown closes the bound Feishu transport and a late owner quote cannot execute',async t=>{
 const f=await exercise(t);
 const {preview}=await f.challenge();
 assert.equal(f.callbacks.length,1);
 assert.equal(typeof f.callbacks[0],'function');
 await f.callbacks[0]();
 await f.mounted.stop();
 assert.equal(f.sdkStats.closed,1);
 await f.send('确认',{parent:preview.id});
 await f.quiet();
 assert.equal(f.nativeCreates.length,0);
 assert.equal(f.nativeCalls.length,0);
});
