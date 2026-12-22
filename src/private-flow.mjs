import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PENDING_MS = 5 * 60_000;
const MAX_TEXT = 1500;
const MAX_PENDING = 8;
const BAD_TEXT = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/u;
const token = (value, prefix) => typeof value === 'string' &&
  value.startsWith(prefix) && /^[A-Za-z0-9_-]{4,128}$/u.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const nonNegative = v => Number.isSafeInteger(v) && v >= 0;
const validText = (s,max) => typeof s === 'string' && s.length > 0 && s.length <= max &&
  s.trim().length > 0 && s.isWellFormed() && !BAD_TEXT.test(s);
const help = '这里仅接收本人的单聊纯文本。发送问题，引用对应的确认消息回复“确认”或“取消”。不会读取文件、使用工具或自动重试。';

function usage(value) {
  if (!value || value.model !== 'deepseek-flash' || !validText(value.text, 16_384)) return null;
  const {inputTokens,outputTokens}=value;
  if ((inputTokens != null && !nonNegative(inputTokens)) ||
      (outputTokens != null && !nonNegative(outputTokens))) return null;
  return {model:value.model,input:inputTokens??null,output:outputTokens??null};
}
function renderResult(value, counts) {
  const visible = Array.from(value.text);
  const answer = visible.length > 1500 ? visible.slice(0,1500).join('')+'\n（飞书显示已截断；可在本机 DSH 查看完整回复。）' : value.text;
  const measured = counts.input === null && counts.output === null ? '用量未回传' :
    '输入 '+(counts.input??'未知')+' Token，输出 '+(counts.output??'未知')+' Token';
  return 'DeepSeek 桌面 · '+counts.model+' · '+measured+'\n\n'+answer;
}

export function createPrivateFlow({binding,stateDir,workspace,execute,reply,signal,now=Date.now,onDiagnostic}={}) {
  const {appId,ownerOpenId,p2pChatId}=binding??{};
  if(!/^cli_[0-9a-f]{16}$/iu.test(appId??'') || !token(ownerOpenId,'ou_') || !token(p2pChatId,'oc_') ||
    !isAbsolute(stateDir??'') || !isAbsolute(workspace??'') || typeof execute!=='function' ||
    typeof reply!=='function' || typeof now!=='function') throw new TypeError('private_flow_config');
  const db=new DatabaseSync(join(stateDir,'private-v1.sqlite'),{allowExtension:false,timeout:3000});
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; '+
      'CREATE TABLE IF NOT EXISTS ingress (message_hash TEXT PRIMARY KEY);'+
      'CREATE TABLE IF NOT EXISTS task (id TEXT PRIMARY KEY, status TEXT NOT NULL,'+
      ' expires_at INTEGER NOT NULL, model TEXT, input_tokens INTEGER, output_tokens INTEGER);');
  } catch(e){ db.close(); throw e; }
  const seen=db.prepare('INSERT OR IGNORE INTO ingress (message_hash) VALUES (?)');
  const add=db.prepare("INSERT INTO task (id,status,expires_at) VALUES (?, 'waiting', ?)");
  const update=db.prepare('UPDATE task SET status=?,model=?,input_tokens=?,output_tokens=? WHERE id=? AND status=?');
  const pending=new Map();
  let closed=false, active=false, sending=0;
  const stopped=()=>closed||signal?.aborted===true;
  const report=code=>{try{onDiagnostic?.(code);}catch{}};
  function close(){
    if(closed)return;
    closed=true;
    pending.clear();
    signal?.removeEventListener('abort',close);
    db.close();
  }
  signal?.addEventListener('abort',close,{once:true});
  if(signal?.aborted)close();
  const transition=(id,from,to,m=null)=>!stopped()&&
    update.run(to,m?.model??null,m?.input??null,m?.output??null,id,from).changes===1;
  async function tell(parent,text) {
    if(stopped()) return null;
    try{
      const result=await reply(parent,text);
      if(stopped()||!token(result?.messageId,'om_')||result.messageId===parent||
        result.chatId!==p2pChatId||result.parentMessageId!==parent)throw new Error('reply_lineage');
      return result.messageId;
    } catch {if(!stopped())report('feishu_delivery_unconfirmed');return null;}
  }

  async function onMessage(event){
    if(stopped()||event?.chatType!=='p2p'||event.chatId!==p2pChatId||event.senderOpenId!==ownerOpenId||
      event.contentType!=='text'||!token(event.messageId,'om_')||typeof event.text!=='string')return;
    if(!seen.run(digest(appId+'\0'+event.messageId)).changes)return;
    const time=now();
    const raw=event.text.trim();
    const quoted=pending.get(event.replyToMessageId);
    const expiredExact=quoted!==undefined&&time>=quoted.until;
    for(const [parent,task] of pending){
      if(time>=task.until){ pending.delete(parent);transition(task.id,'waiting','expired'); }
    }
    if(raw==='确认'||raw==='取消'){
      if(!token(event.replyToMessageId,'om_'))return;
      const task=pending.get(event.replyToMessageId);
      if(!task){if(expiredExact)await tell(event.messageId,'这条确认已过期，未调用模型。');return;}
      if(raw==='取消'){
        pending.delete(event.replyToMessageId);
        if(transition(task.id,'waiting','cancelled'))await tell(event.messageId,'已取消；未调用模型。');
        return;
      }
      if(active){
        await tell(event.messageId,'另一条任务正在处理。若仍要运行这条，请稍后重新引用确认。');
        return;
      }
      pending.delete(event.replyToMessageId);
      if(!transition(task.id,'waiting','running'))return;
      active=true;
      try {
        if(!await tell(event.messageId,'已确认。正在请求 DeepSeek 桌面端。')) {
          transition(task.id,'running','progress_unconfirmed');
          return;
        }
        if(stopped())return;
        let result, measure;
        try {
          result=await execute({taskId:task.id,project:{id:'cast',cwd:workspace},text:task.text,expectedModel:'deepseek-flash'});
          measure=usage(result);
          if(!measure)throw new Error('invalid_native_receipt');
        } catch (e) {
          const known=e?.code==='native_dsh_not_submitted'||e?.code==='native_dsh_invalid_scope';
          if(transition(task.id,'running',known?'not_submitted':'outcome_unknown'))
            await tell(event.messageId,known?'DSH 桌面预检未通过，未提交模型请求。不会自动重试。':'未获得可核实的桌面回执。结果未知，不会自动重试。');
          return;
        }
        if(!transition(task.id,'running','completed',measure))return;
        if(!await tell(event.messageId,renderResult(result,measure)))transition(task.id,'completed','delivery_unconfirmed',measure);
      } finally {active=false;}
      return;
    }
    if(raw==='/help'){await tell(event.messageId,help);return;}
    const command=/^\/ask[ \t\r\n]+([\s\S]+)$/u.exec(raw);
    if(raw.startsWith('/')&&!command){await tell(event.messageId,'这里只有纯文本问答和 /help，不支持此命令。');return;}
    if(event.replyToMessageId){await tell(event.messageId,'如需新任务，请发一条单独的文字。');return;}
    const text=command?.[1].trim()??raw;
    if(!validText(text,MAX_TEXT)){
      await tell(event.messageId,'请发送 1500 字符以内的普通文字，不要包含凭据、附件或控制字符。');
      return;
    }
    if(pending.size+sending>=MAX_PENDING){await tell(event.messageId,'待确认的请求已满。请先处理已有请求。');return;}
    const id=randomUUID(),until=time+PENDING_MS;
    add.run(id,until);
    sending++;
    try {
      const replyId=await tell(event.messageId,
        '此任务只把下方文字发给已登录的 DeepSeek 桌面端，不开放工具。请在 5 分钟内引用本条回复“确认”或“取消”。\n\n'+text);
      if(stopped())return;
      if(!replyId){transition(id,'waiting','challenge_unconfirmed');return;}
      if(now()>=until||pending.has(replyId)){transition(id,'waiting','expired');return;}
      pending.set(replyId,{id,text,until});
    } finally {sending--;}
  }
  return Object.freeze({onMessage,close});
}
