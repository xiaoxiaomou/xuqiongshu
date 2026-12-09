# 天翼星辰 TeleAI 接入说明

接入已完成并验证接线（2026-12-08）。只差一步人工操作：填 API Key。

## 已验证

- 端点：`https://api-maas.teleai.com.cn/v1/chat/completions`（OpenAI 兼容，Chat Completions 协议）
- 鉴权：`Authorization: Bearer <API Key>`
- xuqiongshu 链路实测：服务端 → teleai 网关 → 401「协议入口 API Key 无效」如实回传，
  保存逻辑正确（测试不通过就不落盘，配置未被污染）
- 预设已进 PRESETS 与 KNOWN_MODELS，`node build.js` 已重建，服务已重启验证

## 你需要做的（约 2 分钟）

1. 登录控制台：https://console.teleai.com.cn/model-service-web/system-management/api-key
   （模型服务 → API Key 管理，先确认已订阅模型：文章适用 Xing4.0-29B-A4B / Xing4.0-29B-Intent /
   TeleChat3-438B-A24B / Xing4.1-Preview）
2. 复制 API Key（注意：AppID `7a17b02c...` 不是 API Key，两者不同）
3. 打开 http://localhost:7788 → 设置 → API：
   - 服务商选「天翼星辰 TeleAI」（地址/模型已自动填好）
   - 粘贴 API Key → 保存（会先实测一句，通了才存）

## 可选模型（KNOWN_MODELS 已内置）

| 模型 | 说明 |
| --- | --- |
| TeleChat3-438B-A24B | 旗舰语义大模型，默认 |
| Xing4.1-Preview | 新一代预览 |
| Xing4.0-29B-A4B | 代码/工程向 |
| Xing4.0-29B-Intent | 意图理解，直出执行参数 |

协议支持 Chat Completions / Anthropic / Responses 三种，xuqiongshu 用 OpenAI 格式即可。
