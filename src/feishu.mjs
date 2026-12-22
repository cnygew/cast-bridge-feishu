import { setTimeout as delay } from 'node:timers/promises';

const SDK = '@larksuiteoapi/node-sdk';
const RECEIVE_EVENT = 'im.message.receive_v1';
const MAX_INBOUND_CHARS = 8192;
const MAX_REPLY_BYTES = 16 * 1024;
const MAX_REPLY_IDS = 256;
export const SDK_SILENT_LOGGER = Object.freeze(Object.fromEntries(
  ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'log'].map((level) => [level, () => {}])
));

const id = (value, prefix) => typeof value === 'string' && value.startsWith(prefix) && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const eventKey = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const messageId = (value) => id(value,'om_') && value.length > 3;
const textPostKeys = new Set(['tag','text','style','un_escape']);
const postStyles = new Set(['bold','underline','lineThrough','italic']);
const postControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const plainPost = (value) => typeof value === 'string' && value.isWellFormed() && !postControls.test(value);

// A narrow optional convenience for pastes, not an approval protocol or file parser.
function readPlainPost(content,mentions) {
  if (content.length > 32768 || (mentions !== undefined && (!Array.isArray(mentions) || mentions.length))) return null;
  let body;
  try { body=JSON.parse(content); } catch { return null; }
  if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>k!=='title'&&k!=='content') ||
      (body.title!==undefined&&!plainPost(body.title)) || !Array.isArray(body.content) || !body.content.length || body.content.length>128) return null;
  const lines=body.title?[body.title]:[];
  for (const row of body.content) {
    if (!Array.isArray(row)||row.length>64) return null;
    let line='';
    for (const node of row) {
      if (!node || node.tag!=='text'||!plainPost(node.text)||Object.keys(node).some(k=>!textPostKeys.has(k))||
          (node.un_escape!==undefined&&node.un_escape!==false)||
          (node.style!==undefined&&(!Array.isArray(node.style)||node.style.length>4||!node.style.every(v=>postStyles.has(v))))) return null;
      line+=node.text;
      if (line.length>4096) return null;
    }
    lines.push(line);
  }
  const text=lines.join('\n').replace(/\r\n?/g,'\n').trim();
  if (!text || text.length>4096 || /^\/?(?:approve|cancel|forget)(?:\s|$)/i.test(text))return null;
  return text;
}

function normalize(event, { appId, ownerOpenId, groupChatId, botOpenId, p2pChatId, includeReplyParent, includeTextPosts }) {
  const message = event?.message;
  const post = includeTextPosts===true && message?.message_type==='post' && message?.chat_type==='p2p' && message?.chat_id===p2pChatId;
  if (event?.app_id !== appId || event?.sender?.sender_type !== 'user' ||
      event?.sender?.sender_id?.open_id !== ownerOpenId || (!post && message?.message_type !== 'text') ||
      !eventKey(event?.event_id) || !id(message?.message_id, 'om_') || !id(message?.chat_id, 'oc_') ||
      (p2pChatId!==undefined && message?.chat_type==='p2p' && message.chat_id!==p2pChatId) ||
      typeof message.content !== 'string' || message.content.length > 6 * MAX_INBOUND_CHARS) return null;
  let text;
  try { text = post ? readPlainPost(message.content,message.mentions) : JSON.parse(message.content)?.text; }
  catch { return null; }
  if (typeof text !== 'string' || text.length > MAX_INBOUND_CHARS || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return null;
  const keepRaw = includeReplyParent===true && !post && message.chat_type==='p2p' &&
    p2pChatId!==undefined && message.chat_id===p2pChatId;
  if(!keepRaw) text=text.trim();
  if (message.chat_type === 'group') {
    if (!groupChatId || message.chat_id !== groupChatId || !Array.isArray(message.mentions)) return null;
    // Require both the SDK-provided bot identity and its leading text placeholder.
    const botMention = message.mentions.find((mention) =>
      mention?.id?.open_id === botOpenId && /^@_user_\d+$/.test(mention?.key ?? ''));
    if (!botMention) return null;
    if (!text.startsWith(botMention.key) || !/^\s/.test(text.slice(botMention.key.length))) return null;
    text = text.slice(botMention.key.length).trimStart();
  } else if (message.chat_type !== 'p2p') return null;
  if (!text.trim()) return null;
  const replyTo = includeReplyParent===true && !post && message.chat_type==='p2p' &&
    messageId(message.parent_id) && message.parent_id!==message.message_id ? message.parent_id : undefined;
  return Object.freeze({ eventId: event.event_id, messageId: message.message_id, chatId: message.chat_id,
    chatType: message.chat_type, senderOpenId: ownerOpenId, text,
    ...(includeReplyParent===true?{contentType:post?'post':'text'}:{}),
    ...(replyTo?{replyToMessageId:replyTo}:{}) });
}

export function pairIdentity(event,appId,code) {
  const ownerOpenId=event?.sender?.sender_id?.open_id;
  if (!id(ownerOpenId,'ou_') || !/^\/pair [a-f0-9]{24}$/.test(code)) return;
  const msg=normalize(event,{appId,ownerOpenId});
  if(msg?.chatType==='p2p' && msg.text===code) return {appId,ownerOpenId,p2pChatId:msg.chatId};
}

async function loadSdk(injected) {
  let mod = injected;
  if (!mod) {
    try { mod = await import(SDK); }
    catch { throw new Error('Official Feishu SDK unavailable; install the version declared by Cast Bridge.'); }
  }
  const api = mod.WSClient ? mod : mod.default;
  // SDK 1.78.0 assigns zero to both Feishu and SelfBuild.
  if (!api?.Client || !api?.WSClient || !api?.EventDispatcher || api?.Domain?.Feishu == null || api?.AppType?.SelfBuild == null) {
    throw new Error('Official Feishu SDK API is unavailable or incompatible.');
  }
  return api;
}

export function createFeishuTransport({ appId, appSecret, ownerOpenId, groupChatId, botOpenId, p2pChatId,
  includeReplyParent, includeTextPosts, returnReplyReceipt, onMessage, onError, onDiagnostic, sdk } = {}) {
  function trace(stage,code) {
    try { onDiagnostic?.(stage+(Number.isSafeInteger(code)&&code>0?' '+code:'')); } catch {}
  }
  if (typeof appId !== 'string' || !/^cli_[0-9a-fA-F]{16}$/.test(appId) || typeof appSecret !== 'string' ||
      !appSecret.trim() || !id(ownerOpenId, 'ou_') || typeof onMessage !== 'function') {
    throw new Error('Feishu transport requires appId, appSecret, ownerOpenId and onMessage.');
  }
  const groupConfigured = groupChatId !== undefined || botOpenId !== undefined;
  if (groupConfigured && (!id(groupChatId, 'oc_') || !id(botOpenId, 'ou_') || botOpenId === ownerOpenId)) {
    throw new Error('Feishu group mode requires distinct botOpenId and an exact groupChatId.');
  }
  if ((p2pChatId!==undefined&&!id(p2pChatId,'oc_')) ||
      (includeTextPosts===true&&(includeReplyParent!==true||!id(p2pChatId,'oc_')))) {
    throw new Error('Feishu text-post mode requires explicit private chat and reply-lineage scope.');
  }
  const accepted = new Map();
  const recentReplies = new Set();
  let active;
  const report = (message) => {
    // The SDK may include request/config objects in errors. Never pass them on.
    try { void Promise.resolve(onError?.(new Error(message))).catch(() => {}); } catch {}
  };
  const close = (connection) => {
    if (active === connection) {
      active = undefined;
      accepted.clear();
      recentReplies.clear();
    }
    connection.closed = true;
    try { connection.ws?.close(); } catch { report('Feishu transport close failed.'); }
  };

  async function connect(connection) {
    let api;
    try { api = await loadSdk(sdk); }
    catch (error) { close(connection); throw error; }
    if (connection.closed) throw new Error('Feishu transport stopped during startup.');
    try {
      const options = { appId, appSecret, domain: api.Domain.Feishu, appType: api.AppType.SelfBuild, logger: SDK_SILENT_LOGGER };
      const http=api.defaultHttpInstance;
      // Only expose allowlisted correlation IDs on failed token requests.
      function correlation(headers){
        for(const field of ['x-tt-logid','x-request-id']){
          const value=headers?.[field];
          if(typeof value==='string'&&/^[a-zA-Z0-9_-]{8,100}$/.test(value))
            trace('飞书 '+field+' '+value);
        }
      }
      const httpInstance=onDiagnostic && http ? new Proxy(http,{
        get(target,key){
          if(key!=='post' && key!=='request')return Reflect.get(target,key);
          return (...args)=>{
            trace(key==='post'?'正在申请应用访问令牌':'正在向飞书提交回复');
            if(key==='post'&&args[0]==='https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal'){
              return target.post(args[0],args[1],{...args[2],$return_headers:true}).then(({data,headers})=>{
                if(!data?.tenant_access_token)correlation(headers);
                return data;
              },err=>{correlation(err?.response?.headers);throw err;});
            }
            return target[key](...args);
          };
        }
      }):undefined;
      connection.client = new api.Client({...options,...(httpInstance?{httpInstance}:{})});
      connection.ws = new api.WSClient({
        ...options,
        autoReconnect: true,
        onError: () => { if (active === connection && connection.running) report('Feishu long connection failed.'); },
      });
      if (typeof connection.ws.close !== 'function' || typeof connection.ws.getConnectionStatus !== 'function' ||
          typeof connection.client.im?.v1?.message?.reply !== 'function') {
        throw new Error('Incompatible SDK connection or reply methods');
      }
      const eventDispatcher = new api.EventDispatcher({ logger: SDK_SILENT_LOGGER }).register({
        [RECEIVE_EVENT]: (event) => {
          if (active !== connection || (!connection.running && connection.ws.getConnectionStatus().state !== 'connected')) return;
          const message = normalize(event, { appId, ownerOpenId, groupChatId, botOpenId, p2pChatId, includeReplyParent, includeTextPosts });
          if (!message) {
            trace(event?.app_id!==appId?'忽略：应用不匹配':
              event?.sender?.sender_id?.open_id!==ownerOpenId?'忽略：发送人不匹配':
              event?.message?.chat_type!=='p2p'?'忽略：非绑定私聊或群聊条件不符':
              event?.message?.message_type!=='text'?'忽略：请手动输入纯文本 help':'忽略：事件格式不符');
            return;
          }
          trace('已收到消息，发送人校验通过');
          accepted.delete(message.messageId);
          accepted.set(message.messageId, {chatType:message.chatType,chatId:message.chatId});
          if (accepted.size > MAX_REPLY_IDS) accepted.delete(accepted.keys().next().value);
          // ACK Feishu immediately. Task dedupe is durable in the coordinator, not here.
          setImmediate(() => {
            if (active !== connection) return;
            void Promise.resolve().then(() => onMessage(message)).catch(() => report('Feishu message handler failed; no retry attempted.'));
          });
        }
      });
      await connection.ws.start({ eventDispatcher });
      // WSClient.start starts the handshake asynchronously. A resolved start() is not a connected client.
      for (let attempts = 0; attempts < 150 && !connection.closed; ++attempts) {
        const state = connection.ws.getConnectionStatus().state;
        if (state === 'connected') {
          connection.running = true;
          return;
        }
        if (state !== 'connecting' && state !== 'reconnecting') break;
        await delay(100);
      }
    } catch { /* do not expose credentials or headers through SDK error objects */ }
    if (active === connection) close(connection);
    throw new Error('Feishu long connection not connected. Check the SDK version, app credentials and event subscription configuration.');
  }

  return Object.freeze({
    start() {
      if (active) return active.start;
      const connection = { closed: false, running: false };
      active = connection;
      connection.start = connect(connection);
      return connection.start;
    },
    async stop() { if (active) close(active); },
    async reply(messageId, text) {
      const connection=active;
      if (!connection?.running) throw new Error('Feishu transport is not running.');
      const target = accepted.get(messageId);
      if (!target || (returnReplyReceipt===true&&target.chatType!=='p2p')) {
        throw new Error('Feishu reply requires an accepted inbound message ID in the configured scope.');
      }
      const {chatType,chatId}=target;
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_REPLY_BYTES) {
        throw new Error('Feishu reply requires nonempty, bounded text.');
      }
      try {
        const result = await connection.client.im.v1.message.reply({
          path: { message_id: messageId },
          data: { msg_type: 'text', content: JSON.stringify({ text }), ...(chatType === 'group' ? { reply_in_thread: true } : {}) }
        });
        if (result?.code === 0) {
          if (returnReplyReceipt!==true) {trace('飞书已确认回复');return;}
          const newId=result.data?.message_id;
          const echoedParent=result.data?.parent_id;
          if (active===connection && id(newId,'om_') && newId.length>3 && newId!==messageId &&
              result.data?.chat_id===chatId && (echoedParent===undefined||echoedParent===messageId) &&
              !recentReplies.has(newId)) {
            recentReplies.add(newId);
            if(recentReplies.size>2048)recentReplies.delete(recentReplies.values().next().value);
            trace('飞书已确认回复');
            return Object.freeze({messageId:newId,chatId,parentMessageId:messageId});
          }
          trace('飞书回复的绑定回执未确认');
        } else trace('飞书未确认回复，业务码',result?.code);
      } catch (err) {
        const token=/^failed to get tenant_access_token, code: (\d+|unknown),/.exec(err?.message??'');
        const code=err?.code??err?.cause?.code;
        if(token){
          trace('申请应用访问令牌失败，业务码 '+token[1]);
          if(token[1]==='21001'){
            trace(/^failed to get tenant_access_token, code: 21001, msg: Access denied by access control policy\b/i.test(err.message)
              ?'飞书明确返回访问控制策略拒绝，请联系管理员核对策略。'
              :'请管理员核查飞书令牌接口的访问控制记录，具体原因待确认。');
            trace('排查时间 UTC '+new Date().toISOString());
          }
        }
        else if(err?.response) {
          trace('回复请求失败，HTTP 状态',err.response.status);
          if(Number.isSafeInteger(err.response.data?.code))trace('飞书业务码',err.response.data.code);
        } else if(['ECONNRESET','ECONNREFUSED','ECONNABORTED','ETIMEDOUT','ENOTFOUND','EAI_AGAIN','ERR_NETWORK','ERR_BAD_RESPONSE','CERT_HAS_EXPIRED','UNABLE_TO_VERIFY_LEAF_SIGNATURE','SELF_SIGNED_CERT_IN_CHAIN','ERR_INVALID_URL','ERR_TLS_CERT_ALTNAME_INVALID','ERR_CANCELED','ERR_INVALID_CHAR'].includes(code)){
          trace('网络或请求错误 '+code);
        } else trace(err instanceof TypeError?'SDK 请求参数或类型异常':'SDK 未获得 HTTP 响应');
      }
      throw new Error('Feishu reply failed or was not confirmed.');
    }
  });
}
