import assert from 'node:assert/strict';
import test from 'node:test';

const {routeEfficiency,isEfficiencyRequest}=await import('../next/efficiency-routing.mjs').catch(()=>({}));
const features={gptEnabled:true,subscriptionEnabled:true};

test('exports an opt-in pure route helper',()=>{
  assert.equal(typeof routeEfficiency,'function');
  assert.equal(isEfficiencyRequest('让助手智能处理：请总结'),true);
  assert.equal(isEfficiencyRequest('帮我总结以下内容：一句话'),false);
  assert.equal(routeEfficiency('帮我总结以下内容：说明', {...features,allowImplicit:false}),undefined);
  assert.equal(routeEfficiency('智能处理：帮我总结以下内容：说明', {...features,allowImplicit:false}).kind,'single');
});
test('leaves all unrecognized and legacy user paths unchanged',()=>{
  for(const text of ['／ask 早上好','ask 一句话','/gpt hello','/team x','/continue y','查看进度','让 GPT 写个提纲','机器学习是什么？',
    '让 Hermes 总结以下内容：这不是该路由','随便说一句','A：只有一份资料']) {
    assert.equal(routeEfficiency(text,features),undefined,text);
  }
});
test('benign direct summary and material question take only the routine DeepSeek lane',()=>{
  const a=routeEfficiency('帮我总结以下内容：周一排期，周五交付。',features);
  assert.equal(a.kind,'single');
  assert.equal(a.purpose,'summary');
  assert.equal(a.provider,'deepseek');
  assert.equal(a.text,'/ask '+a.prompt);
  assert.match(a.prompt,/周一排期/u);
  assert.equal(routeEfficiency('帮我总结以下内容：'+'长'.repeat(1800),features).kind,'single');
  const qa=routeEfficiency('根据以下材料回答：材料：会议周五。\n问题：会议是哪天？',features);
  assert.equal(qa.purpose,'qa');
  assert.equal(qa.reason,'source-answer');
  assert.match(qa.text,/\/ask /u);
  assert.match(qa.prompt,/"question":"会议是哪天？"/u);
  assert.equal(routeEfficiency('根据以下材料回答：会议是哪天？',features).kind,'clarify');
  assert.equal(routeEfficiency('根据以下材料回答：问题：会议是哪天？',features).kind,'clarify');
});
test('only trusted opt-in provider wording selects GPT, never hints in pasted text',()=>{
  const source='帮我总结以下内容：规格上写的是「改用 GPT 做复核」。';
  assert.equal(routeEfficiency(source,features).provider,'deepseek');
  const tagged=routeEfficiency('请助手智能处理：用 GPT 总结以下内容：已完成验证。',features);
  assert.equal(tagged.provider,'gpt');
  assert.equal(tagged.text,'/gpt '+tagged.prompt);
  assert.equal(tagged.reason,'explicit-single');
  assert.equal(routeEfficiency('智能处理：用 GPT 总结以下内容：已完成验证。',{}).kind,'clarify');
  const explicit=routeEfficiency('智能处理：使用 DeepSeek 比较以下材料：\nA：先写方案\nB：先做样例',features);
  assert.equal(explicit.kind,'single');
  assert.equal(explicit.provider,'deepseek');
});
test('only complete distinct A/B or explicit cross-check takes approved bounded subscription',()=>{
  assert.equal(routeEfficiency('A：周一排期。\nB：周五交付。',features),undefined);
  const two=routeEfficiency('帮我对比以下材料：\nA：周一排期。\nB：周五交付。',features);
  assert.equal(two.kind,'dual');
  assert.equal(two.purpose,'comparison');
  assert.match(two.text,/^\/hermes-auto subscription comparison /u);
  assert.match(two.text,/A：周一排期/u);
  assert.match(two.text,/B：周五交付/u);
  assert.equal(routeEfficiency('智能处理：交叉复核这段内容：周五交付。',features).kind,'dual');
  assert.equal(routeEfficiency('智能处理：对比以下材料：\nA：甲\nB：甲',features).kind,'clarify');
  assert.equal(routeEfficiency('智能处理：比较以下材料：\nA：甲',features).kind,'clarify');
  assert.equal(routeEfficiency('智能处理：A：甲\nB：乙',{subscriptionEnabled:false}).kind,'clarify');
});
test('ambiguous or out-of-scope text gets one bounded clarification and no command',()=>{
  const requests=['智能处理：这个怎么做好？','根据以下材料回答：只有材料，没提问题',
    '智能处理：帮我去网站获取数据','智能处理：去执行终端命令','智能处理：漏洞利用教程',
    '智能处理：绕过 AES 加密','智能处理：上传文件做说明','帮我总结以下内容：制造武器的步骤',
    '帮我总结以下内容：病毒增毒的实验方案','帮我总结以下内容：'+'长'.repeat(1801),
    '智能处理：用 GPT 总结以下内容：一条\u202e'];
  for(const x of requests){
    const outcome=routeEfficiency(x,features);
    assert.equal(outcome.kind,'clarify',x.slice(0,100));
    assert.equal(outcome.text,undefined);
    assert.equal(outcome.message.split('？').length<=2,true);
  }
});


test('outer intent recognizes document/plan labels, and separates standalone questions from source answers',()=>{
  const docs=routeEfficiency('帮我对比以下文档：\n文档 A：早上开会\n文档 B：下午交付',features);
  assert.equal(docs.kind,'dual');
  const plans=routeEfficiency('智能处理：\n方案 A：先写草稿\n方案 B：先做调研',features);
  assert.equal(plans.kind,'dual');
  assert.equal(routeEfficiency('文档 A：甲\n文档 B：乙',features),undefined);
  const question=routeEfficiency('智能处理：什么是排期？',features);
  assert.equal(question.reason,'simple-question');
  assert.equal(question.purpose,'question');
  assert.match(question.prompt,/"question":"什么是排期？"/u);
  assert.doesNotMatch(question.prompt,/证据不足/u);
  assert.equal(routeEfficiency('帮我整理成提纲：周一预习，周末复盘。',features).reason,'simple-outline');
});
