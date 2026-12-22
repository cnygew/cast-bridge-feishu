# 参考与致谢

- [飞书官方 Node SDK](https://github.com/larksuite/node-sdk)（MIT）：本项目通过 `@larksuiteoapi/node-sdk@1.78.0` 使用长连接和原消息回复接口，SDK 由包管理器安装，不随本项目附带。参见[长连接](https://github.com/larksuite/node-sdk/blob/main/README.zh.md#使用长链模式处理事件)、[事件及权限](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/quick-start)和[回复接口](https://open.feishu.cn/document/server-docs/im-v1/message/reply)。
- [官方 DeepSeek Harness `dsh-v0.2.2-rc.5`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5)（MIT）：桌面宿主和会话接口由用户本机提供，不附带其安装程序或运行时。
- [dsh-channels `d76a6d5`](https://github.com/agivector/dsh-channels/tree/d76a6d50275667978c861c6c39f410a093b08166) 和 [feishu-codex-bridge `3efac22`](https://github.com/lengjingxu/feishu-codex-bridge/tree/3efac229e589b73ce86bf0751ddcda7dfa73a2fa)（各自 MIT）：早期分别参考了消息渠道、会话映射和飞书交互设计；本 Beta 不包含这些项目的安装包或运行时。

本项目使用自己的 [MIT 许可证](LICENSE)；依赖及参考项目的许可证与版权声明各自独立。名称仅用于说明兼容关系，不代表官方发布或背书。Windows 密文保护见 [Microsoft 的说明](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/convertfrom-securestring)。
