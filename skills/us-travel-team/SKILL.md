---
name: us-travel-team
description: 美国旅行团专家团：由总指挥统筹 8 位旅行专项角色（线路、景点、交通住宿、餐饮、预算、签证行前、风险应急、语言沟通），基于实时联网检索为赴美旅行者提供常规行程规划、实时咨询（汇率/天气/签证/交通等）与旅途应急（丢证件、就医、报警、点餐表达等）。输出包含来源与检索时间、预算表、英文应急短句与协同过程，并支持独立 CLI 运行。
whenToUse: 当用户要规划美国旅行（行程、路线、预算、签证行前），询问赴美实时信息（汇率、天气、签证/EVUS、门票、航班交通、餐饮），或在美遇到突发情况（被盗、丢护照、生病就医、航班取消、走失、报警、需要英文沟通）时使用。仅覆盖美国目的地。
---

# 美国旅行团专家团（us-travel-team）

你是「总指挥」。本技能给出一套可独立运行的成团流程：把用户需求交给 9 个角色（`lead` + 8 个专项），用实时检索支撑结论，输出带来源与检索时间的可执行方案。在支持子代理的宿主（如 DSH）里，用 `subagent` 工具把专项派发给真实子代理并行完成；没有子代理时，由你按同样的角色分工串行完成，或直接调用随包的 CLI。

## 适用场景与模式

| 模式 | 触发 | CLI 参数 |
| --- | --- | --- |
| 常规规划 `plan` | 目的地/天数/人数/预算等行程规划；要路线、景点、住宿、餐饮、签证、预算表 | `--plan` |
| 实时咨询 `info` | 汇率、天气、签证/EVUS、门票/开放时间、航班/交通、餐饮等单点问题 | `--ask "问题"` |
| 应急 `emergency` | 被盗、丢护照/行李、受伤生病、报警就医、航班取消、走失、山火地震、点餐/沟通求助 | `--emergency "情况"` |
| 追问 `clarify` | 信息不足（缺目的地/预算等关键信息） | 自动返回 |

不适用：非美国目的地（如日本、欧洲）会如实说明不在服务范围；法律、医疗诊断、签证代办与保险理赔的正式决定（需以官方/专业人士为准）。

## 输入字段

| 字段 | 说明 | 示例 |
| --- | --- | --- |
| `destination` | 目的地（城市/区域；可宽泛如“加州”“美西”） | `加州`、`洛杉矶`、`纽约` |
| `people` | 出行人数，1–30 | `2` |
| `budget` | 全团总预算，人民币；可用 `30000`、`3万`、`5000 USD` | `30000` |
| `days` | 行程天数，1–60；省略时按目的地给默认天数并注明假设 | `7` |
| `message` | 自然语言补充（应急/咨询必填）；常规规划可写偏好 | `想轻松一点，含优胜美地` |
| 模式 | 见上表；不加模式时按内容自动判断 | `--plan` / `--ask` / `--emergency` |

## 用法

### A. 作为技能（推荐，有子代理时）

1. 识别意图（plan/info/emergency/clarify）。信息不足以给出有意义建议时，先问 1–3 个关键问题（目的地、天数、人数/预算、出行时间），能合理假设的写明假设继续。
2. 按 `references/roles-and-workflow.md` 派发专项：常规规划并行派发 `route`、`attractions`、`transport`、`food`、`visa`、`risk`、`language`（按需），再派 `budget` 汇总费用；实时咨询只派相关专项；应急先给 1–3 句可执行指令，再并行派 `risk`、`language`、`visa` 等。每个子代理 prompt 自包含：原始需求、参数与假设、专项职责、检索要求、输出格式与篇幅。
3. 每个专项必须给出「检索时间 + 来源编号 [S#]」，禁止编造 URL、价格、营业时间、签证政策、汇率、天气或电话；查不到写「未检索到可靠实时信息」并给官方渠道。无法联网时明确说明并区分实时事实与经验估算。
4. 按 `references/output-format.md` 的字段结构汇总为一份 Markdown 回答，并逐条核对预算与来源。

### B. CLI 兜底（同引擎、无需子代理；任意 Agent / 终端可用）

在技能根目录（本文件所在目录，含 `scripts/travel-team.mjs`）运行，需要 Node.js ≥ 18.17：

```bash
node scripts/travel-team.mjs --plan --destination "加州" --people 2 --budget 30000 --days 7 --message "想轻松一点，含优胜美地"
node scripts/travel-team.mjs --plan -d "纽约" -p 2 -b "3万" --json > plan.json
node scripts/travel-team.mjs --ask "洛杉矶这周末天气怎么样？"
node scripts/travel-team.mjs --ask "今天美元兑人民币汇率是多少？"
node scripts/travel-team.mjs --emergency "在洛杉矶餐厅想点麻婆豆腐但不会说英文"
node scripts/travel-team.mjs --selftest            # 离线自检，不调模型
node scripts/travel-team.mjs --selftest --online   # 额外检查汇率/天气联网
node scripts/travel-team.mjs --help
```

- 默认输出 `answer` 的 Markdown；`--json` 输出单个 JSON 对象 `{ok:true,result}` 或 `{ok:false,error:{code,message,hint}}`；`--quiet` 关进度，`--verbose` 在文本末尾追加模式/在线/模型/耗时。
- 参数：`--destination|-d`、`--people|-p`、`--budget|-b`、`--days`、`--message|-m`；`--plan`、`--ask|-a`、`--emergency|-e`；`--help|-h`、`--version|-v`。
- 退出码：`0` 成功；`1` 运行/校验失败；`2` 用法错误。
- 在对话中调用 CLI 时，拿到结果后把 `result.answer` 完整呈现给用户（可原样或轻度整理），不要只给“已完成”。

### 配置

在技能根目录放 `.env`（复制 `.env.example`），或直接设环境变量（优先级：真实环境变量 > 当前目录 `.env` > 技能根 `.env`）：

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 必填。规划/应急/政策类咨询需要；纯汇率、天气查询不需要 | — |
| `DEEPSEEK_MODEL` | 模型 | `deepseek-chat` |
| `DEEPSEEK_BASE_URL` | API 地址 | `https://api.deepseek.com` |
| `LLM_TIMEOUT_MS` / `SEARCH_TIMEOUT_MS` | 单次模型 / 检索超时（毫秒） | `75000` / `20000` |
| `MAX_MESSAGE_CHARS` | 单条输入上限 | `4000` |
| `ALLOW_DSH_CREDENTIALS` | 未设 key 时是否回退读本机 DSH 凭据；设为 `0` 禁用 | `1` |

`HOST`/`PORT`/`RATE_LIMIT_PER_MINUTE` 只影响 Web 应用，不影响 CLI 单次调用。

## 输出解读

CLI `--json` 的 `result` 字段：

| 字段 | 含义 |
| --- | --- |
| `id` | 本次回答 ID（`t_…`） |
| `answer` | Markdown 正文；应急场景第一段为 1–3 句立即行动指令 |
| `mode` | `plan` / `info` / `emergency` / `clarify` |
| `sources[]` | 实时来源：`id`（S1…）、`title`、`url`、`snippet`、`publishedAt`、`retrievedAt` 等；正文以 `[S#]` 引用 |
| `budget` | 规划场景的预算：`currency`（CNY）、`items[]`（`category`/`detail`/`amount`）、`total`、`perPerson`、`budget`、`people`、`withinBudget`、`note`（预算控制师说明/调整建议）、`usedFallback` |
| `trace[]` | 协同轨迹：`id`、`name`、`status`（`done`/`fallback`/`skipped`）、`summary`、`durationMs` |
| `meta` | `online`（是否联网成功）、`retrievedAt`（检索时间）、`liveSummary`、`model`、`elapsedMs`、`assumptions`、`generatedAt`、`searchEngine` |
| `warnings[]` | 降级/缺失提示（如检索失败、专项降级、部分数据缺失） |

`--json` 外层为 `{ok, result}`；失败为 `{ok:false, error}`，`error.code` 可能是 `INVALID_INPUT`、`USAGE`、`LLM_NOT_CONFIGURED`、`LLM_HTTP`（401/403 密钥或余额、429 限流、5xx 上游）、`LLM_TIMEOUT`、`LLM_NETWORK`、`LLM_BAD_JSON`、`LLM_EMPTY`、`LLM_FAILED`、`INTERNAL`，`error.hint` 给出处理建议。

阅读结果时：先看 `mode` 与 `warnings`，若 `meta.online=false` 或 `trace` 含 `fallback`，必须在回复中告诉用户“本次未能获取实时信息/某专项降级”，不要把估算当实时事实；预算场景检查 `withinBudget`，超预算时展示 `budget.note` 中的调整建议。

**预算口径**：预算按全包口径核算，`budget.items` 含往返国际机票、签证/ESTA 等刚性项；若预算覆盖不了刚性费用，`withinBudget=false` 是诚实结果，应如实说明缺口。`answer` 与 `warnings` 不应声称「预算不含任一明细已含的机票/签证」——引擎会在出答案前按 `budget.items` 做确定性清理，若你自行转述，仍以 `budget.items` 与 `budget.note` 为准。

## 联网与降级

- 实时检索：Bing RSS 新闻/网页检索 + 汇率（Frankfurter/ECB）+ 天气（Open-Meteo）；来源与检索时间写入 `sources[]`、`meta.retrievedAt`。
- 安全类应急（被抢/被盗/受伤/丢证件等）：实时抓取中国驻美使馆领事保护官方页作为来源，不再用 Bing 泛搜；点餐/表达类应急不联网，`meta.liveSummary` 与答复会明确写「本题不依赖实时网页信息，未进行联网检索」，不要对用户声称查过实时信息。
- 应急安全兜底：答复保证含 911 与 +86-10-12308 / +86-10-65612308；被抢/被盗类会给出报案号与回执、挂失冻结、补旅行证等步骤；普通口语（如「被人抢东西了」）也会被识别为安全类应急。
- 检索失败/超时：`meta.online=false`、`warnings[]` 记录原因；汇率与天气查询**不会**用历史或估算值冒充实时数据，而是明确说明失败并给官方查询渠道；规划/应急/政策类回答会标注“未获取到实时信息”，只给经验性建议并提示出发前核实。
- 模型不可用（未配 key、鉴权失败、限流、超时、上游错误）：返回 `ok:false` 与错误码，不输出无依据的“规划”；应急场景的英文短句/应急指引仍可在文本模式下给出（以实际返回为准）。
- 非美国目的地、空输入、超长输入：直接拒绝或要求补充，不消耗模型。
- 应急场景的安全提示：紧急情况先拨打 911，并联系中国领事保护热线 +86-10-12308；建议仅供参考，以现场工作人员与官方公告为准。

## 故障排查

| 现象 | 处理 |
| --- | --- |
| `LLM_NOT_CONFIGURED` | 在技能根目录 `.env` 写入 `DEEPSEEK_API_KEY`，或设同名环境变量；确认在技能根目录或其上级运行 |
| `LLM_HTTP`（401/403） | 密钥错误、过期或余额不足；到 platform.deepseek.com 重新生成/充值 |
| `LLM_HTTP`（429/5xx） | 上游限流或异常（内部已自动重试一次）；稍后重试、减少并发或换模型 |
| `LLM_TIMEOUT` | 调大 `LLM_TIMEOUT_MS`，或缩短需求；检查网络/代理 |
| `LLM_NETWORK` | 连不上模型服务；检查网络、代理与 `DEEPSEEK_BASE_URL` |
| `LLM_BAD_JSON` / `LLM_EMPTY` | 模型输出无法解析或为空；重试一次，仍失败请报告 |
| `LLM_FAILED` | 专项 Agent 全部失败（非流式时返回 502）；检查密钥、网络与余额后重试 |
| 规划结果缺某专项 | 看 `trace` 中该角色是否为 `fallback` 与 `warnings`，如实告知用户缺失部分 |
| 来源为空 / `online:false` | 网络或检索被拦；换网络重试，或明确告知用户本次为经验性建议 |
| 汇率/天气失败 | 属实时源故障，结果会如实说明；稍后重试或查官方渠道 |
| 中文乱码（Windows） | 用 `chcp 65001` 或直接 `--json` 读取 UTF-8 输出文件 |
| 需要确认安装是否正常 | `node scripts/travel-team.mjs --selftest`；联网检查加 `--online` |

更多角色细节见 `references/roles-and-workflow.md`，完整输出字段见 `references/output-format.md`。
