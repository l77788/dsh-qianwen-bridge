# dsh-qianwen-bridge（DSH 千问桌面端 Bridge · 脱客户端版）

把本机已登录的 **「千问」桌面端**（`Qianwen`，数据目录 `%LOCALAPPDATA%\Qianwen`，实测版本 `5.5.3.357`）模型接入 **DeepSeek Harness** 的模型选择器，分组名 **「千问桌面端」**。

> 它对接的是 **千问桌面端（Qianwen）**，不是「千问办公（QwenWork）」；机器上已有的 `dsh-qwenwork-bridge-community` 用于千问办公，两者互不干扰。

## v0.2 升级：脱客户端，纯 Node 本地离线签名

学习并移植了开源项目 [Johorion/magpie-qwenapp](https://github.com/Johorion/magpie-qwenapp)（MIT）的核心思路，彻底去掉了 v0.1 对千问客户端进程与本地调试端口的依赖：

- **`sign` 纯算法复现**：WSG 签名即 `uint16BE(15351) || HMAC-SHA1(record_secret, value_to_sign)`，小写 hex；与千问桌面端 `quantum.wsg.sign` 输出逐字节一致。
- **`X-U-SIGN-WG` 本地生成**：`MD5(vcode前5位 + serviceTicket + uId + nickname + vcode末位)` 大写后，用 WSG AES-128-CBC（record secret 派生 key=IV）加密；配合 `X-U-KPS-WG`、`X-U-VCODE` 直接通过原生鉴权。
- **本机原生票据读取**：只读 `%LOCALAPPDATA%\Qianwen\User Data\qianwen_user_info\*`（外层 WSG AES + 内层 Chromium v10 AES-256-GCM；主密钥来自 `Local State` 的 DPAPI 封装，经 PowerShell `ProtectedData` 在当前进程内存中解出并校验，**不写入磁盘**）。不打开被千问独占锁定的 Cookies SQLite，**千问运行中或完全关闭时都能读**。
- **零进程依赖**：不启动/不连接 `qianwen.exe`，不需要 `--remote-debugging-port`，不加载官方 DLL，不读 DOM，不修改千问文件与系统代理。

数据流：

```text
DSH（pi-ai openai-completions）
  -> 本地回环 shim（127.0.0.1 随机端口 + 进程内随机 Bearer）
  -> Node 纯 JS 签名（HMAC-SHA1 / AES-128-CBC）+ 本机原生票据
  -> https://chat2.qianwen.com/v1/chat/completions（千问官方 OpenAI 兼容接口）
```

## 功能

- 模型分组「千问桌面端」：优先从千问账号模型面板 `/api/v1/agent/model/panel` 动态拉取，失败用内置实测快照（Qwen4-Max、Qwen3.8-Max、Qwen3.8-Flash、MiniMax-M4、Kimi-K3.2-Flash、DeepSeek-V4.1-Flash、GLM-5.4、Kimi-K3.1-Pro、DeepSeek-V4-Pro）。
- 流式输出（SSE 逐 token）、思考过程（`reasoning_content`）、OpenAI 原生工具调用（`tools` / `tool_calls`）、`system` / `tool` 多轮消息、真实 token usage、非流式汇总。
- **推理等级选择（v0.2.1 新增）**：模型选择器旁出现推理等级控件。各模型的真实档位从千问面板 `reasoningEffortList` 归一为 DSH 规范档位（默认 `high`，可按模型选择 `low` / `medium` / `high` / `xhigh`），并写入 pi-ai `thinkingLevelMap` 映射到千问真实上游值：

  | 模型 | 可选项（DSH 档位 → 千问上游 `reasoning_effort`） |
  | --- | --- |
  | Qwen4-Max | 低 → `low`；高 → `high`；极高 → `xhigh` |
  | Qwen3.8-Max / Qwen3.8-Flash | 低 → `low`；高 → `medium`；极高 → `xhigh` |
  | MiniMax-M4 | 低 → `low`；中 → `medium`；高 → `high`；极高 → `xhigh` |
  | Kimi-K3.2-Flash / Kimi-K3.1-Pro | 低 → `low`；高 → `high`；极高 → `max` |
  | DeepSeek-V4.1-Flash / DeepSeek-V4-Pro / GLM-5.4 | 低 → `low`；高 → `high`；极高 → `max` |

  千问没有真正可靠的“关闭思考”档位（传 `none` 仍会思考），因此不提供误导性的 Off 档；默认统一为各模型共有的“高”档语义。若手动调用本地 shim，也可直接传 `reasoning_effort`，shim 会透传上游。
- 额度/会员提示保护：千问把“额度已用尽 / 开通会员恢复额度”当正文下发时识别为额度错误，不冒充模型回答输出。v0.4.1 起还会识别上游以 `meta_data.multi_load` 结构化卡片（`membership_payment_buttons_card` / `above_quota_5h`）下发的提示；遇到 5 小时滚动用量上限时，错误信息会带上上游给出的恢复时间（例如「上游提示将在 21:26 恢复」）。
- 选中「千问桌面端」模型时，模型选择器左侧显示可用积分（悬停显示 5 小时窗口与周额度剩余量）。
- **独立设置界面（v0.3.0 起，v0.4.0 重做）**：在 DSH 的 **设置 → 千问桌面端** 提供仿 Trae / WorkBuddy 的管理卡片：顶部是千问图标、标题与说明，大圆角卡片内分为 **账号 / 模型 / 设置 / 诊断** 四个页签，底部固定「放弃修改 / 保存」栏。
  - **账号**：显示登录状态、昵称、可用积分（含 5 小时窗口 / 周额度），可一键刷新账号与积分；
  - **模型**：列出每个模型的厂商、ID、最大上下文、最大输出和推理档位，并可逐模型勾选是否出现在 DSH 模型选择器中（「已启用 N / M 个」）；
  - **设置**：开关输入框工具栏积分读数、开关第三方模型、开关启动时自动刷新目录、填写千问 `userDataDir`；
  - **诊断**：插件版本、供应商 ID、目录来源、启用/目录数量、凭据读取时间、是否需要千问进程与调试端口。
  界面只通过本插件自己的宿主路由读写，不调用其它插件，也不读取 DOM。
- 账号更替自动生效：每次读取会检查账号文件 mtime/size，在千问重新登录后自动使用新票据。

## 使用前提

1. Windows 已安装并登录过 **千问桌面端**（只需登录过一次，之后可以完全退出千问）。
2. 默认读取 `%LOCALAPPDATA%\Qianwen\User Data`；若千问数据目录在别处，在插件配置 `userDataDir` 填入该路径。
3. DSH 中选「千问桌面端」的模型发送消息即可；不需要配置 API Key，也不需要开任何端口。

## 配置项

下列配置均可在 **设置 → 千问桌面端 → 设置 / 模型** 中修改，点击卡片底部「保存」写入 DSH profile 的插件配置（volatile 字段即时生效）；也可以直接编辑 profile 的 `cordis.patch.yml`。

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `userDataDir` | `""`（自动 `%LOCALAPPDATA%\Qianwen\User Data`） | 千问桌面端 userData 目录 |
| `includeThirdPartyModels` | `true` | 是否包含千问面板内的第三方模型（DeepSeek / GLM / Kimi / MiniMax 等） |
| `refreshCatalogOnStart` | `true` | 启动时若本机有千问登录凭据，自动拉取最新模型目录 |
| `showCreditsBadge` | `true` | 选中千问桌面端模型时，是否在输入框工具栏显示积分读数 |
| `disabledModelIds` | `[]` | 在 DSH 模型选择器中停用的模型 id 列表（模型目录中仍保留） |

## 状态与排错路由（必须通过 DSH 宿主登录态鉴权）

- 路由注册为 `auth: 'required'`，由 DSH `webServer` 在进入 handler 前完成登录态鉴权，并把认证后的 `peer` 作为 handler 第三个参数传入；插件直接使用宿主传入的 `peer`，不再对同一请求二次鉴权。仅当宿主没有提供 `peer` 时才回退到 `connection.requestRejection(req)`（较新 DSH）或 `connection.admit(...)`（DSH 0.4.0-rc.2）；拿不到 `connection` 或鉴权抛错时一律拒绝，不会退回到只检查 Host/Origin/回环地址。
- `GET /plugins/dsh-qianwen-bridge/status`：登录态、用户 ID/昵称、模型目录来源、是否依赖千问进程（恒为否）等。
- `GET /plugins/dsh-qianwen-bridge/refresh`：重读本机凭据并强制刷新模型目录。
- `GET /plugins/dsh-qianwen-bridge/balance`（`?force=1` 穿透 30 秒缓存）：积分余额、5 小时窗口、周额度。
- `POST /plugins/dsh-qianwen-bridge/config`：保存界面里的插件配置。请求体为 JSON，可包含 `userDataDir`（字符串）、`includeThirdPartyModels` / `refreshCatalogOnStart` / `showCreditsBadge`（布尔）、`disabledModelIds`（字符串数组）；由宿主 `configEditor` 校验并持久化，随后重读本机凭据、刷新模型目录并通知适配器重建模型快照。与其它路由一样必须通过 DSH 宿主登录态鉴权，未登录返回 401。

## 本机缓存与隐私

- 本机关联缓存目录 `~/.dsh/qianwen-bridge/`：磁盘上只保留随机生成的设备标识 `device.json`（`utdid`/加密后的 `ut`/`uidWsg`，权限 0600）。**OS Crypt 主密钥、`serviceTicket`、`kpsWg` 等登录凭据只在进程内存中使用**，不写入缓存、不打印日志、不上报第三方。v0.4.2 起旧版遗留的明文主密钥缓存 `os-crypt-key.hex` 会在加载时先被同长度零字节覆盖再删除，之后每次需要时重新经 DPAPI 解到内存中。
- 上游请求只访问固定 HTTPS 白名单：`chat2.qianwen.com/v1/chat/completions`、`qwen-agent-api.qianwen.com/api/v1/agent/model/panel`、`member.qianwen.com/api/entitlement/credits/query`；禁止重定向、不携带任意外部 URL。
- 使用这些模型会消耗千问账号自身的积分/额度，请自行确认符合千问用户协议。停用插件不会修改千问文件或账号状态。

## 致谢与许可

- [Johorion/magpie-qwenapp](https://github.com/Johorion/magpie-qwenapp)（MIT，Copyright (c) 2026 johorion）：WSG 纯 JS 签名、原生账号解密、原生请求头/端点与额度提示识别的思路和部分适配代码来源。详见 `NOTICE.md` 与 `LICENSE.johorion`。
- 本插件以 MIT 许可发布。

## 已知限制

- 仅验证 Windows 桌面端；原生账号字段与签名常量按千问 `5.5.3.357` 实测，未来客户端大改协议可能需要同步更新。
- 模型选择器内当前只声明文本输入。
