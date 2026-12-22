import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,basename} from 'node:path';
import {createPrivateFlow} from '../src/private-flow.mjs';
const binding={appId:'cli_0000000000000000',ownerOpenId:'ou_fixture_owner',p2pChatId:'oc_fixture_private'};
function setup(t,{badReceipt=false}={}){
 const base=realpathSync(tmpdir());
 const dir=realpathSync(mkdtempSync(join(base,'dsh-private-flow-fixture-')));
 
 let clock=1000, n=0;
 const events=[],calls=[];
 const make=()=>createPrivateFlow({
  binding,stateDir:dir,workspace:dir,now:()=>clock,
  execute:async x=>{calls.push(x);return {text:'私聊合成回执',model:'deepseek-flash',inputTokens:12,outputTokens:3};},
  reply:async (parent,text)=>{const messageId='om_fixture_reply_'+(events.length+1);events.push({messageId,parent,text});return {messageId,chatId:badReceipt?'oc_other_private':binding.p2pChatId,parentMessageId:parent};}
 });
 let m=make();
 t.after(()=>{m.close();if(dirname(dir)===base&&basename(dir).startsWith('dsh-private-flow-fixture-'))rmSync(dir,{recursive:true,force:true});});
 const send=(text,options)=>m.onMessage({eventId:'ev_fixture_'+(++n),messageId:'om_fixture_in_'+n,chatId:binding.p2pChatId,chatType:'p2p',senderOpenId:binding.ownerOpenId,contentType:'text',text,...options});
 return {dir,events,calls,send,shift:n=>clock+=n,restart(){m.close();m=make();},close(){m.close();}};
}
test('owner direct text quote consumes exactly one task and preserves only metadata',async t=>{
 const f=setup(t);const source='仅用于测试的私聊正文甲乙';
 await f.send(source);
 assert.equal(f.events.length,1);
 assert.match(f.events[0].text,/仅用于测试的私聊正文甲乙/u);
 assert.equal(f.calls.length,0);
 const replyToMessageId=f.events[0].messageId;
 await f.send('确认',{replyToMessageId,senderOpenId:'ou_other_fixture'});
 await f.send('确认',{replyToMessageId,chatId:'oc_other_fixture'});
 await f.send('确认',{replyToMessageId,contentType:'post'});
 await f.send('确认',{rootId:replyToMessageId});
 await f.send('确认\n另请继续',{replyToMessageId});
 assert.equal(f.calls.length,0);
 await Promise.all([f.send('确认',{replyToMessageId}),f.send('确认',{replyToMessageId})]);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].text,source);
 const final=f.events.find(e=>e.text.includes('私聊合成回执'));
 assert.match(final.text,/输入 12.*输出 3/u);
 f.close();
 const saved=readFileSync(join(f.dir,'private-v1.sqlite'));
 assert.equal(saved.includes(Buffer.from(source)),false);
 assert.equal(saved.includes(Buffer.from('私聊合成回执')),false);
});
test('restart erases pending permission and historical request cannot be replayed',async t=>{
 const f=setup(t);const original='om_frozen_fixture_request';
 await f.send('测试内容',{messageId:original});
 const replyToMessageId=f.events[0].messageId;
 f.restart();
 await f.send('确认',{replyToMessageId});
 await f.send('测试内容',{messageId:original});
 assert.equal(f.calls.length,0);
 assert.equal(f.events.length,1);
});
test('expired, cancelled and wrong challenge delivery authorizations never dispatch',async t=>{
 const f=setup(t);
 await f.send('第一份合成事例');
 const old=f.events[0].messageId;
 f.shift(5*60*1000+1);
 await f.send('确认',{replyToMessageId:old});
 await f.send('/ask 第二份合成事例');
 const next=f.events.findLast(e=>e.text.includes('第二份合成事例')).messageId;
 await f.send('取消',{replyToMessageId:next});
 await f.send('确认',{replyToMessageId:next});
 assert.equal(f.calls.length,0);
 const g=setup(t,{badReceipt:true});
 await g.send('第三份合成事例');
 assert.equal(g.events.length,1);
 await g.send('确认',{replyToMessageId:g.events[0].messageId});
 assert.equal(g.calls.length,0);
});
