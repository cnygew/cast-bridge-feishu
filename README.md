# Cast Bridge 文字分流

这是一个可离线运行的中文纯文本路由器。它判断请求适合单模型处理、双模型复核，还是需要补充信息，并给出固定的中文理由。它只生成建议，不连接飞书，不启动模型、桌面客户端或后台服务。

- 普通摘要、提纲或文字问答建议用 DeepSeek；明确指定 GPT 且启用该选项时，可建议 GPT。
- 明确对照两份不同材料或要求交叉复核，且启用了双模型选项时，建议由 Hermes 协调 DeepSeek 和 GPT。
- 对不支持或不明确的请求，返回澄清，或不接管该请求；不会擅自改走另一路径。

## 运行测试

需要 Node.js 24 或更新版本，无需安装 npm 依赖。在此目录运行：

```sh
node --test test/next-efficiency-routing.test.mjs test/next-efficiency-copy.test.mjs
```

## 调用示例

把如下示例保存在此目录的 `.mjs` 文件中，再用 Node.js 运行。示例只处理虚构文字。

```js
import {routeEfficiency} from './next/efficiency-routing.mjs';
import {renderEfficiencyContext} from './next/efficiency-copy.mjs';

const decision = routeEfficiency(
  '智能处理：帮我总结以下内容：周二开会，周五交付。',
  {allowImplicit: false}
);
console.log(renderEfficiencyContext(decision) ?? decision?.message);
// 这次只用 DeepSeek：总结一份材料。
```

`allowImplicit: false` 只识别带「智能处理：」的请求。`gptEnabled` 和 `subscriptionEnabled` 默认关闭；打开它们只让函数返回对应的路由建议，不会连接服务。

参考资料见 [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md)。
