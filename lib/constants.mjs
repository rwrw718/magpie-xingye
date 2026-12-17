// 常量（appkey 为星野 App 的环信 key，全局固定）
//
// 🔴 设备指纹不在这里。每个账号的指纹（oaid / deviceId / anonUserId / smDeviceId /
//    urlSignature / 机型 / 时区）是**账号凭据的一部分**，登录时填写或自动生成，
//    存在 $HOME/.cache/magpie/xingye-accounts.json 的 `device` 字段里。
//    插件源码不内置任何真机参数，详见 lib/device.mjs。

export const PROVIDER = "xingye";
export const PROVIDER_NAME = "星野";
export const API_BASE = "https://api.xingyeai.com";
export const APPKEY = "1147220623101786#xingye";
export const APP_ID = 600;
export const SIGN_SALT = "987c331b";
export const MSYNC_HOST = "msync-im1.easemob.com";
export const MSYNC_PORT = 12012;
export const WS_HOST = "connection.xingyeai.com";
export const WS_PATH = "/connection/ws";
// 2026-12-10：对齐当前 App（抓包实测 2.65.205 / 2650205）。
// 图片链路（npc_editor/batch_presigned_upload_url）在新版本上才存在，旧版本号会被当老客户端。
export const VERSION_CODE = 2650205;
export const VERSION_NAME = "2.65.205";

export const EA_APP_KEY = APPKEY; // easemob appkey = 同值

export const AGORA_VID = 1192019;
export const AGORA_CID = 714527;
export const EASEMOB_BASE = "https://a1-xingye.easemob.com";
