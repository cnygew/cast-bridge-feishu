const singleReasons=Object.freeze({
  'simple-summary':'总结一份材料',
  'source-answer':'根据一份材料回答',
  'simple-question':'回答一个明确的纯文字问题',
  'simple-outline':'整理一份文字提纲',
  'explicit-single':'按你的指定'
});
const dualReasons=Object.freeze({
  'two-sources':'对照两份材料',
  'explicit-cross-check':'按你的要求交叉复核'
});

export const efficiencyHelp=
  '用「智能处理：」开头，贴上任务和必要的文字材料。简单问答或单份摘要用 DeepSeek，也可以明确指定 GPT；对照两份材料或明确要求交叉复核时，由 Hermes 协调。';

export function renderEfficiencyContext(selection){
  if(!selection||typeof selection!=='object'||Array.isArray(selection)||
     !Object.hasOwn(selection,'kind')||!Object.hasOwn(selection,'reason'))return undefined;
  const {kind,provider,reason}=selection;
  if(typeof reason!=='string')return undefined;
  if(kind==='dual'&&provider===undefined&&Object.hasOwn(dualReasons,reason)){
    return '这次用 Hermes 协调 DeepSeek 和 GPT：'+dualReasons[reason]+'。';
  }
  if(kind!=='single'||!Object.hasOwn(selection,'provider')||!Object.hasOwn(singleReasons,reason))return undefined;
  const label=provider==='deepseek'?'DeepSeek':
    provider==='gpt'&&reason==='explicit-single'?'GPT（模拟运行时）':undefined;
  return label===undefined?undefined:'这次只用 '+label+'：'+singleReasons[reason]+'。';
}
