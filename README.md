# Cast Bridge：飞书私聊 ↔ DeepSeek Harness 桌面

**Beta `0.1.0-beta.1`**。用手机在飞书私聊发文字问题，回复 `确认` 后，由 Windows 上的 DeepSeek Harness（DSH）桌面端作答。桥接默认关闭，只接受绑定的本人私聊；不处理群聊、附件或项目文件，也不会改用其他模型入口。

兼容目标是 **Windows + 官方 DSH Desktop `0.2.2-rc.5` + 自己登录的 DeepSeek 桌面账号**。此 Beta 提供离线测试；尚未在全新 Windows 用户和全新飞书应用上完成安装到实际问答的验证。

## 准备

- 用自己的 Windows 账户运行 DSH，在桌面端登录自己的 DeepSeek 账号。这个版本不配置或共享模型账号。
- 安装 Node.js 24 或更新版本用于配对和测试。DSH 内部运行插件，不由这个 Node 进程代替桌面端。
- 在本目录可离线运行 `node --test`。准备配对时，用可信包源执行 `npm ci --ignore-scripts` 安装锁定的飞书官方 SDK `@larksuiteoapi/node-sdk@1.78.0`。

## 1. 绑定自己的飞书机器人

1. 在[中国大陆飞书开放平台](https://open.feishu.cn/app)创建**企业自建应用**，打开机器人能力，使用范围只设为自己。申请 `im:message.p2p_msg:readonly`（接收用户发给机器人的单聊消息）和 `im:message:send_as_bot`（以应用身份发消息）。不需要历史消息或卡片回调权限。
2. 用**运行 DSH 的同一个 Windows 账户**打开 PowerShell，在本目录运行。先替换示例 App ID；在脚本提示时输入自己的 App Secret，文字不会显示。脚本用 Windows DPAPI（CurrentUser）加密，只保存在本机当前账户的专用目录，不要复制给别人或换账户使用。

   ```powershell
   $AppId = 'cli_0000000000000000' # 替换示例
   $StateDir = Join-Path $env:LOCALAPPDATA "CastBridge\apps\$AppId"
   .\Save-FeishuSecret.ps1 -AppId $AppId
   node pair.mjs --app-id $AppId --state-dir $StateDir
   ```

3. 看到「长连接已建立」后，在应用后台选择「使用长连接接收事件」，添加 `im.message.receive_v1`，保存并发布；按所在租户要求完成审核。无需公网入站端口或 Webhook。
4. 10 分钟内，将终端显示的 `/pair ...` **只私发给自己的机器人**。看到配对成功后，临时连接会关闭，不会向模型发任务。若审核超过配对时限，通过后重新运行配对，不沿用旧配对码。同一应用不要同时开两条监听。

配对后用 `node doctor.mjs --app-id $AppId --state-dir $StateDir` 检查本机依赖和文件。预检不解密、不联网，也不代表已经接通桌面。

## 2. 启用与使用

1. 在 DSH 桌面「插件管理 → 添加插件」选本目录绝对路径，先不要立即启用。也可按 [DSH 官方安装说明](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/docs/user/develop/basic/publish.zh.md)，在本目录运行 `dsh plugin --profile desktop add .`；这只安装插件，执行仍由 DSH 桌面端负责。
2. 备份自己的 desktop profile 配置，参照 [cordis.example.yml](cordis.example.yml) 把该插件的一项合并到 `cordis.patch.yml`。填入自己的 App ID 和上一步的 `$StateDir`，准备好后才设 `enabled: true`；不改其他插件或默认模型。然后正常重开 DSH 桌面。
3. 在绑定私聊发 `/help`，检查机器人能回复，但不会叫模型。然后发一条无敏感信息的测试问题，可直接写文字或用 `/ask <问题>`。核对提示里的任务内容和回传说明，再对**那一条提示**点「回复」，5 分钟内只发 `确认` 或 `取消`。不引用或引用错误不会启动任务，重复确认也不会再次提交。

桥接在本机保留去重和任务状态；已批准的输入和答复仍会进入 DSH 新建的原生会话记录。不要粘贴密钥或不想留在飞书、本机记录中的内容。没有结果时不要直接重发：先查原消息和客户端状态。

暂停时将该项设回 `enabled: false`，再正常重载 DSH。保留原有应用、配对和任务记录；不需要删除已有文件。另见 [参考与致谢](ACKNOWLEDGMENTS.md)。

本项目使用 [MIT 许可证](LICENSE)。
