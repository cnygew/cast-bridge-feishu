import assert from 'node:assert/strict';
import test from 'node:test';

import {renderEfficiencyContext,efficiencyHelp} from '../next/efficiency-copy.mjs';

test('shows whether one model was selected and why without adding quality or price promises',()=>{
  assert.equal(typeof renderEfficiencyContext,'function');
  assert.equal(renderEfficiencyContext({kind:'single',provider:'deepseek',reason:'simple-summary'}),
    '这次只用 DeepSeek：总结一份材料。');
  assert.equal(renderEfficiencyContext({kind:'single',provider:'deepseek',reason:'source-answer'}),
    '这次只用 DeepSeek：根据一份材料回答。');
  assert.equal(renderEfficiencyContext({kind:'single',provider:'deepseek',reason:'explicit-single'}),
    '这次只用 DeepSeek：按你的指定。');
  assert.equal(renderEfficiencyContext({kind:'single',provider:'gpt',reason:'explicit-single'}),
    '这次只用 GPT（模拟运行时）：按你的指定。');
});
test('mentions Hermes and both models only for known dual routing reasons',()=>{
  assert.equal(renderEfficiencyContext({kind:'dual',reason:'two-sources'}),
    '这次用 Hermes 协调 DeepSeek 和 GPT：对照两份材料。');
  assert.equal(renderEfficiencyContext({kind:'dual',reason:'explicit-cross-check'}),
    '这次用 Hermes 协调 DeepSeek 和 GPT：按你的要求交叉复核。');
});
test('renders fixed copy without reproducing user task, source, causes or unknown classifications',()=>{
  const normal={kind:'single',provider:'deepseek',reason:'source-answer'};
  const extra={...normal,task:'TASK_FIXTURE',prompt:'PROMPT_FIXTURE',source:'SOURCE_FIXTURE',
    rawCause:'ERROR_FIXTURE',quality:'QUALITY_FIXTURE',price:'FEE_FIXTURE'};
  assert.equal(renderEfficiencyContext(extra),renderEfficiencyContext(normal));
  for(const unknown of [null,false,[],{},'deepseek',
    {...normal,reason:'untrusted model cause'},
    {...normal,reason:'__proto__'},
    {...normal,provider:'constructor'},
    {kind:'single',provider:'gpt',reason:'source-answer'},
    {kind:'single',provider:'deepseek',reason:'explicit-cross-check'},
    {kind:'dual',provider:'gpt',reason:'two-sources'},
    {kind:'dual',reason:'simple-summary'}])
    assert.equal(renderEfficiencyContext(unknown),undefined);
  assert.equal(typeof efficiencyHelp,'string');
  assert.match(efficiencyHelp,/DeepSeek.*GPT.*Hermes/u);
  assert.doesNotMatch(efficiencyHelp,/更便宜|节省|免费|保证|最优|最佳|硬封顶/u);
});
