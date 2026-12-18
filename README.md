# magpie-xingye — 星野 Magpie 供应商插件

把「星野」（`com.xingye.app`，MiniMax 的角色扮演 App）接入 Magpie：
**手机验证码登录** → 每个角色（NPC）是一个模型 → 对话走**自建协议**发送并接收回复（不经过星野 App 代发）。

## 原理

| 环节 | 通道 |
|---|---|
| 登录 | HTTPS `api.xingyeai.com/weaver/api/v1/account/{send_verification_code,login}` |
| 请求签名 | 头 `x-sign = sha1(sorted(query)+body+`\"x-timestamp=<ms>\"`+`\"salt=987c331b\"`)`（小写 hex）；URL 不需 `signature` 参数 |
| 鉴权 | 头 `x-token` = 登录返回的 `auth_token`，它同时是 **JWT**（`iss:weaver_account`） |
| 发消息 | 明文 TCP `msync-im1.easemob.com:12012`，protobuf：鉴权(f8=3)→上线(f8=1)→绑定(f8=0)→发消息(f8=0) |
| 收回复 | `wss://connection.xingyeai.com/connection/ws?token=<refresh_token>&app_id=600`，推 JSON（`msg`=正文，`is_finish`=结束）。**token 必须用 `refresh_token`**，传 `auth_token` 恒 400 `auth failed` |

发消息帧已与真机抓包**逐字节比对一致**。

## 目录

```
magpie-xingye/
├── index.mjs            # 插件入口：config / auth.loader / provider.models
├── package.json         # magpie.name / icon(星野图标) / engines
├── assets/icon.png      # 星野图标（二进制不入库；用 scripts/set-icon.mjs 注入 package.json）
└── lib/
    ├── constants.mjs     # 域名 / appkey / 版本 / 签名盐（不含任何设备指纹）
    ├── device.mjs        # 账号级设备指纹：生成 / 校验 / 解析（插件不内置真机参数）
    ├── pb.mjs            # protobuf 编解码
    ├── api.mjs           # 公共参数 + x-sign + 登录
    ├── msync.mjs         # 发送（TCP 12012）
    ├── ws.mjs            # 接收（connection WS）
    ├── npcs.mjs          # 角色→模型列表
    ├── proxy.mjs         # OpenAI chat.completions → 发送+接收（支持流式）
    ├── signin.mjs        # 两步登录方法
    ├── session.mjs       # 会话 / 队列 / 帧解析（含 voice 帧与 think 处理）
    ├── tier.mjs          # 思考档切换
    ├── accept.mjs        # HTTP accept_msg 消息体（含原生图片 attachment）
    ├── image.mjs         # 预签名上传 → 识图描述
    ├── poll.mjs          # poll_message 轮询（think_process 唯一来源）
    ├── tools.mjs         # 工具调用文本桥接
    └── state.mjs         # 账号状态落盘
```

> `package.json` 里的 `magpie.icon`（内嵌 256×256 base64）不随仓库分发：需要图标时把一张 PNG 放到
> `assets/icon.png`，再跑 `node scripts/set-icon.mjs` 注入（`package.json` 会被就地更新）。

## 账号级设备指纹（必读）

星野的公共参数里带一整套设备指纹（`oaid` / `device_id` / `anon_user_id` / `sm_device_id` /
`url_signature` / 机型 / 时区）。**插件不内置任何指纹**：指纹属于账号，登录时填写或自动生成，
存在 `~/.cache/magpie/xingye-accounts.json` 的 `device` 字段里，一个手机号一套，之后固定复用。

登录表单第二个字段「设备参数（可留空）」接受两种写法，留空就随机生成一套中性画像：

```
{"brand":"google","model":"Pixel 7","resolution":"1080*2400","osVersion":"14",
 "oaid":"<64 位 hex>","deviceId":123456789012345,"anonUserId":123456789012345,
 "smDeviceId":"<base64>","urlSignature":"<40 位 hex 或空>","timezoneId":"Asia/Shanghai",
 "channel":"xy_bilibili"}
```

也可以写成 `brand=google; model=Pixel 7; deviceId=123456789012345`。字段含义：

| 字段 | 说明 |
|---|---|
| `oaid` | 64 位 hex 匿名设备号；留空自动生成 |
| `deviceId` | 15 位数字，请求的 `device_id` / msync 的 `did` |
| `anonUserId` | 15 位数字，匿名用户 id（登录前的 `user_id`） |
| `smDeviceId` | base64 串，`poll_message` 的 `sm_device_id` |
| `urlSignature` | URL 上的 `signature`，多数接口可省略，默认空 |
| `timezoneId` | 只影响 `poll_message` 的 `timezone_id` |
| `brand`/`model`/`resolution`/`osVersion`/`channel` | 设备画像；`channel` 是 App 渠道常量 |

升级兼容：从旧版（指纹写死在 `lib/device.local.json`）升级时，跑一次
`node scripts/migrate-device-local.mjs` 把原有指纹灌进每个账号，避免服务端判定「换了设备」。
该文件已 gitignore，只在迁移时读一次，平时运行时不再依赖。

`scripts/` 下的探针脚本读 `$XY_ACCOUNTS`（默认 `./accounts.json`），格式与插件状态文件一致，
指纹也从里面取。

## 使用

1. Magpie 里从 GitHub 仓库安装本插件：`github:rwrw718/magpie-xingye`（插件页填入该地址，或命令行 `magpie plugin add github:rwrw718/magpie-xingye`）；更新同样从该仓库拉取（`bun update magpie-xingye` 或插件页更新），不再依赖设备本地目录。
2. 登录方式只有**一个「手机号登录」**：
   - 第一次点「登录」（验证码留空）→ 只发短信；
   - 收到短信后填入验证码，再点一次「登录」→ 完成登录（60 秒内不会重复发码）。
3. 在 provider 编辑里选择要对话的角色（登录后自动列出你的角色）。
4. 正常聊天即可（Magpie 的 agent 会以该角色身份回复）。

## 使用注意

- **使用插件时请关闭星野 App**：服务端限制「单账号单会话」，App 一开就会把插件顶掉（反之亦然）。
- WS token 若被拒（400 `auth failed`）：多半是 `?token=` 传成了 `auth_token`，换 `refresh_token` 即可；仍失败就重新登录。
- **令牌自动续期**：`auth_token` 只有 7 天，插件会在剩余 <10 分钟时自动调 `refresh_auth_token`，
  遇到 `1101010121` 还能续一次并重试；`refresh_token`（92 天）**不会被轮换**，所以插件与 App 可以各自续期。
  只有 refresh_token 也过期/被撤销时才需要重新登录。
- **不要在同一账号上做「刷新令牌」实验**：`refresh_auth_token` 会换新 `auth_token`（`refresh_token` 不轮换），要用就在设备插件里正常续期。

## 已知限制 / 待真机登录后校验

- **msync 鉴权 f18（已解决）**：f18 = `{"vid":1192019,"cid":714527,"token":"<环信 access_token>"}`。
  该 token 由「环信 REST 登录」取得：`POST https://a1-xingye.easemob.com/{org}#{app}/token`
  `{grant_type:password, username:<im账号>, password:<im密码>}` → `access_token`（以 `YWMt` 开头）。
  im 账号/密码来自星野登录响应的 `im_account_info`，插件在 `proxy` 里自动换取（`lib/easemob.mjs`，带缓存）。
  实测：用该 token 作 f18 → msync 发送成功（服务端 ACK）。
- **登录端点是否需要匿名会话**：`send_verification_code` / `login` 可能要求一个匿名前置 token；
  若首次登录报鉴权错，需先做一次匿名初始化。
- **角色列表接口**：`relation/get_user_linking` 等返回结构待真机确认；失败时回退为单个 `npc_default`。
- 流式按 WS 分段增量输出；星野的 `msg` 分段若重叠需按 `index` 去重（当前为简单拼接）。
