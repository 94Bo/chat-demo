# 变更总结：从上游 chat-demo v0.1.4 到当前版本

基线为上游 chat-demo `v0.1.4`（commit `cdf9617`）。相对基线共改动 54 个文件、约 +4000 行（不含本文档），应用名由「API 使用 demo」改为 **Chat**。本文按模块整理当前实现，最后附验证记录。

两类接入点并存：**DeepSeek 官方接入点**（用官方 Key，走官方扩展能力）与**自定义接入点**（任意 OpenAI / Anthropic 兼容网关，只走标准协议）。下文凡写「官方 / 第三方」即指这两者。

## 一、接入点与模型

- `src/services/settings.ts` — 官方接入点保留 `apiKey`；新增 `CustomEndpoint`（BASE URL + API Key（可空）+ 兼容协议 + 导入的模型列表）与当前接入点，存 `chat-demo:custom-endpoints` / `chat-demo:active-endpoint`；访问器 `activeEndpoint()` / `activeBaseUrl()` / `getActiveApiKey()`，增删改与切换方法齐备；`setApiKey` 跟随当前接入点写入对应 Key，接入点存在即视为已配置（允许无 Key）
- `src/services/api/models.ts`（新增）— 请求地址改用运行时 `activeBaseUrl()`；模型列表按 `/models` → `/v1/models` 候选路径回退并本地缓存，内置列表兜底；`parseModels` 兼容只返回 `id` 的网关（名称回落为 id）；`probeEndpoint` 探测 `/anthropic/v1/messages` 或 `/v1/messages` 判定协议，`verifyApiKey` 校验 Key
- `src/services/api/{client,speech}.ts` — Messages / Files 地址按接入点协议拼接（`/anthropic/v1` 或 `/v1`）；空 Key 时不发 `x-api-key` / `Authorization`，兼容免鉴权网关；只有真的用 `file_id` 时才带 `anthropic-beta: files-api-2025-04-14`
- `src/components/settings/EndpointDialog.tsx`（新增）— 填 BASE URL 与 API Key（可留空）→ 获取模型（自动探测协议）→ 勾选要导入的模型（全选/清空、鉴权/网络/CORS 分类提示、无 Messages 接口的提示）→ 保存为当前接入点；删除需两步确认
- `src/utils/url.ts` — 新增 `normalizeBaseUrl`（补协议、去尾斜杠，仅接受 HTTP/HTTPS）

## 二、生成设置与思考强度

- `src/services/settings.ts` — 新增系统提示词、模型、思考挡位、temperature、top_p、max_tokens、内容风控等字段与本地持久化；旧 `thinking` 布尔迁移为 `effort`（`off` → `none`）；新增按模型记录的 `visionModels`（「使用图片理解」）
- `src/services/api/types.ts` — `ChatModel` 放宽为 string；请求体支持 `output_config`、`max_tokens`、`temperature`、`top_p`、`safety_check`
- `src/services/thinking.ts`（新增）— 挡位与文案集中管理：`default`（不设置，由上游决定）、`none`（不开启）与 `minimal / low / medium / high / xhigh / max`；`effortOptionsFor()` 优先用模型声明的 `effort.supported_levels`，否则给通用列表；`effortValue()` 让数字挡位按数字下发；自定义值在切换模型时保留
- `src/components/chatInput/{ModelSelect,EffortSelect,useAvailableModels}.tsx`（新增，替换 `CombinedModelSelect.tsx`）— 把「模型」与「思考强度」拆成两个按钮：模型菜单顶部是「使用图片理解」开关，下面才是模型列表；强度菜单列出 `default / none / 通用挡位`，末尾「自定义…」可填任意值
- `src/components/chatInput/ChatInput.tsx`、`src/components/settings/GenerationSettings.tsx` — 输入框的三个开关为「模型 / 思考强度 / 智能搜索」，设置面板复用同两个组件，逻辑只有一份；设置面板的「模型与推理」顶部另有接入点切换与导入入口
- `src/services/chat/store.ts` — `thinkingParams()` 官方与第三方共用：`default` 两个字段都不发、`none` 发 `thinking:{type:'disabled'}` 并**同时**发 `output_config:{effort:'none'}`（很多网关只认 effort）、其余发 `thinking:{type:'enabled'}` + `output_config:{effort}`；`effort` 一律按字符串发送（网关会把 JSON 数字判为非法）

## 三、对话请求：官方扩展与第三方标准 agent 循环

第三方模型不认识 DeepSeek 的 Chat Engine 扩展（`latest_reminder` 角色会被上游拒绝），也不再依赖云端自动调用的服务端工具，改为「客户端声明工具 + 本地执行 + 结果回传」的标准 agent 循环。

- `src/services/chat/agent.ts`（新增）— `agentTools(search)` 声明 `web_search`（跟随「智能搜索」开关）与 `fetch_url`；`readTurn()` 边把事件交给界面边收集本轮正文与 `tool_use`（参数由 `input_json_delta` 拼装）；`runAgent()` 负责循环：有工具调用就本地执行，把调用块与 `tool_result` 追加进对话再次请求，最多 6 轮；轮数用尽时不再声明工具、强制模型用已有结果收尾；模型直接拒绝 `tools`（400）时去掉工具按普通对话重发一次；网关声称 `tool_use` 却没有调用块时补一次不带工具的收尾请求
- `src/services/api/tools.ts`（新增）— 直接调用 DeepSeek 工具 API：`POST /v1/tools/search`（query + count，返回 title/url/summary/date/site）与 `POST /v1/tools/fetch`（返回 Markdown 正文）。固定使用官方地址与官方 API Key，未配置时给出可执行提示；Fetch 的 404（文档语义为「没有取到可提取的网页正文」）映射为可读说明（非 HTML 文件 / 被站点拦截 / 无正文），响应体无法解析转 `agentToolBadResponse`
- `src/services/api/types.ts` — 新增 `StandardRequest`、`ToolParam`、`ToolResultBlockParam`，`CreateMessageRequest` 收敛为「官方扩展模式」的附加字段，`MessageParam` 的 user 内容支持 `tool_result`
- `src/services/api/parseEvent.ts` — 放行 `input_json_delta`
- `src/services/chat/reply.ts` — `toRequestMessages` 改为选项对象；`standard: true` 时不插入 `latest_reminder` 角色；新增 `standardNote`，把日期/星期/地区/客户端/语言放到本轮提问末尾，系统提示保持恒定，历史消息才是可被上下文缓存命中的稳定前缀
- `src/services/chat/latestReminder.ts` — 新增 `createReminderNote()`，把上述元信息并进系统提示
- `src/services/chat/store.ts` — 自定义接入点用 `standardBody()`（只下发 model / system / messages / temperature / top_p / max_tokens 与思考字段，去掉风控、title 与服务端工具）并走 `runAgent`；服务端标题不可用，改用提问开头兜底会话标题；官方接入点关闭「智能搜索」时连 `tools` 字段都不下发（文档确认该字段可选，空数组等同未提供），两个接入点语义一致

### 联网工具的取舍（本次移除）

曾加过一个 `browser_fetch` 工具：在页面里直接 `fetch()` 目标地址、用 `DOMParser` 取纯文本，试图绕开「服务端只抽 Markdown 正文」的限制。实测**解决不了跨域问题**——同源策略下绝大多数站点不允许跨域读取，失败率远高于服务端抓取，还多出一套「失败后改用 fetch_url」的重试逻辑。该工具已整体移除：

- 删除 `src/services/web/browserFetch.ts` 与空的 `src/services/web/` 目录
- `src/services/chat/agent.ts` — 去掉 `browser_fetch` 声明与执行分支，`agentTools()` 现在只返回 `[web_search, fetch_url]`
- `src/i18n/{zh,en}.ts` — 删除 `agentBrowserFetchFailed / Timeout / Binary / Empty` 四条专属文案；「fetch 404」文案不再引导改用 browser_fetch

现在联网只有两个工具，都由 DeepSeek 服务端执行、无跨域限制：`web_search` 搜索、`fetch_url` 抓取正文。关闭「智能搜索」时，官方与第三方都不下发任何联网工具，模型完全不联网。

### 断流与中断

- `src/services/chat/agent.ts` — `readTurn()` 在「已收到 `message_delta` 但缺 `message_stop`」时按本轮正常结束处理，避免工具往返中途断流被当成已完成
- `src/services/chat/store.ts` — `interrupted` 不再按上一轮残留的 `stopReason` 误判成正常结束，改为显式报错
- `src/services/chat/describe.ts`、`src/i18n/{zh,en}.ts` — 新增「回复被中断」提示，未正常结束的回复不再静默结束

## 四、拒绝内容保留与助手编辑续写

- `src/services/chat/{reply,describe,types}.ts` — 拒绝回复的正文与思考保留在本地；消息新增 `effort` / `sampling` / `safetyLevel` / `edited` 等快照字段，请求按当轮快照构造
- `src/services/chat/store.ts` — 新增编辑助手回复、编辑后继续生成、再次被拒时自动回退新分支；导入改为按 id 合并
- `src/components/messages/AssistantMessage.tsx` / `.module.css` — 助手回复的编辑 UI

## 五、附件、OCR 与语音

DeepSeek 的 OCR / ASR / TTS 都是官方独立服务（`/v1/tools/ocr|asr|tts`），第三方接入点没有这些路径，Files API 同样没有。

- `src/services/api/ocr.ts`（新增）— `recognizeFile()` 调 `POST /v1/tools/ocr`（`purpose=text_recognition`，multipart），按页拼接文本；失败/超时的错误对象与无法解析的响应体都转成 ApiError；单个附件超过 2 万字符截断
- `src/services/api/speech.ts` — ASR / TTS 固定使用官方地址与官方 Key（不按接入点拼接），未配置官方 Key 时给出可操作提示
- `src/services/chat/drafts.ts`、`src/services/attachments.ts`、`src/components/chatInput/DraftAttachments.tsx` — 第三方接入点下不发起上传，附件标记为 `local`（界面与上传完成一致），发送时才处理
- `src/services/chat/store.ts` — 第三方接入点跳过 Files API 补传，改为 `prepareRequestFiles()`：图片且在「使用图片理解」开启时按 base64 内联（长边 2048 内先缩小），其余交给官方 OCR；两种结果都按附件 id 缓存，同一附件只处理一次；本轮提问的附件失败按 `ocrFailed` 收尾，历史附件失败静默跳过
- `src/services/chat/reply.ts` — user 内容支持内联图片块（`source.type === 'base64'`）与 OCR 文本块（`<file name="…">`），第三方接入点不再发送官方 Files API 的 `file_id` 块

## 六、会话列表与侧栏搜索

- `src/services/chat/search.ts`（新增）、`src/services/chat/db.ts` — 搜索已加载会话的标题与正文并返回命中片段；db 新增游标扫描正文、合并导入的事务落库
- `src/components/sider/Sider.tsx` / `Sider.module.css` / `Sider.module.css.d.ts` — 搜索框、结果列表与防抖

## 七、ZIP 备份与历史导入

- `src/services/chat/archive.ts`（新增）— 双格式导出：原版兼容（仅图片原件）/ 扩展包（全部附件原件 + `_app/` 配置快照）；导入兼容两种并回填配置
- `src/services/chat/backup.ts` — 导出以本地库为准（含未保存编辑）；导入按 id 合并、多次累积
- `src/services/chat/history/{toArchive,toLocal,exportArchive,importArchive,paths,format}.ts` / `README.md` — 附件原件读写（图片 + PDF）、缺后缀图片补 `.jpg`、路径统一为 `attachmentPath`

## 八、品牌、文案与工程杂项

- `src/index.html` — 标题改为 Chat，新增内联 favicon
- `src/i18n/zh.ts` / `en.ts` — 上述功能的中英文案（含元信息说明、搜索未配置 Key、工具失败/未知工具/响应无法解析/无结果、自定义挡位、图片理解等）
- `.gitignore` — 忽略本地工作区、导出 ZIP 与锁文件

## 九、验证

本轮（移除 `browser_fetch` 之后）：`npm run type`（tsc）、`npm run lint`（oxlint，135 个文件 0 问题）、`npm run build`（rspack）均通过，`dist` 已重建；`src` 内已无 `browser_fetch` / `browserFetch` 残留引用。

此前各阶段的实测记录（仍然适用于当前实现）：

- 接入点：对本机 one-api 网关（`http://127.0.0.1:8080`）空 Key 探测得到 `openai` 协议与 66 个模型，`fetchModels` / `verifyApiKey` / `streamMessage` 正常
- 标准 agent 循环：首轮请求字段只有 `model,system,temperature,top_p,messages,tools,stream`，模型返回 `tool_use` 后追加 assistant(tool_use) + user(tool_result) 二次请求并给出结论；400 响应验证了「去掉工具重发」的降级路径；`toRequestMessages` 在标准模式下角色序列为 `user,assistant,user`，官方模式仍含 `latest_reminder`
- 思考强度：声明能力的模型挡位为 `default,none,low,high,max`，未声明的为 `default,none,minimal,low,medium,high,xhigh,max`；`none` 需 `thinking.disabled` 与 `effort:none` 同时下发才真正关闭；数字挡位按字符串发送
- 附件：官方请求仍是 `document` / `image` + `file_id`；第三方在图片理解开启时变 `<file>` 文本 + base64 `image` 块、关闭时全部为 `<file>` 文本块；OCR 请求打到 `https://api.deepseek.com/v1/tools/ocr`、`Bearer` 鉴权、`purpose=text_recognition`，分页拼接与超长截断符合预期
