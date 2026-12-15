# 美国旅行团专家团 · DSH Agent 预设

由 **1 位总指挥 + 8 位旅行专项 Agent** 组成的美国旅行规划团队，以 DeepSeek Harness（DSH）Agent 预设的形式发布。给它一个目的地、人数和预算，它会分派专项 Agent 查最新信息、协同完成行程与预算；旅途中遇到突发情况，也可以直接用中文描述，它会先给现在就能执行的指令，再给步骤、英文表达和官方渠道。

本仓库发布的是 **DSH Agent 预设（`@us-travel-team/dsh-agent`）**，随包附带可独立使用的 `us-travel-team` 技能与命令行兜底；不包含独立 Web 应用或 HTTP 服务。

- 当前版本：`1.0.0`
- 验证环境：DSH `0.2.2-rc.1`（桌面版内置 CLI）、Node.js `v26.13.0`、Windows；详见 [docs/VERIFICATION.md](https://github.com/YXpy86/us-travel-team-dsh-agent/blob/main/docs/VERIFICATION.md)
- 许可：MIT

## 能做什么

- **常规旅行规划**：告诉它「2 个人去加州 7 天，总预算 3 万元，想轻松一点、含优胜美地」，总指挥识别需求、拆解任务，并行派发专项 Agent，最终整合成含逐日行程、交通住宿、餐饮、签证行前、风险、预算表、英文沟通卡、来源与协同过程的方案。
- **实时咨询**：汇率、天气、签证/EVUS/ESTA、国家公园门票、营业时间、航班或活动等时效性问题，通过 DSH 的 `web_search` / `web_fetch` 在本次对话中联网获取，并标注检索时间、来源链接与抓取时间；查不到或无法联网时明确说明，不拿旧数据冒充实时结论。
- **旅途应急**：被抢、被盗、丢护照、受伤、生病、航班取消、走失等，先给 1–3 句立即可执行的指令，再展开后续步骤、英文短句和官方渠道。安全类应急会实时抓取中国驻美使馆领事保护页面，并在回答中给出 `911` 与 `+86-10-12308`（或 `+86-10-65612308`）。
- **点餐与沟通**：想点某道菜、说明过敏、问路、就医、报警，给出可以直接说出口的英文、中文谐音或替代表达；这类翻译不依赖联网，答复会明确标注「未进行联网检索」。
- **信息不足会先问**：缺少目的地、天数或关键约束时，先问 1–3 个最关键的问题；能合理假设的，会写明假设再继续，而不是反复追问。

## 团队与协作方式

| 角色 | 职责 |
| --- | --- |
| 总指挥 `lead` | 理解需求、判断意图（规划 / 实时咨询 / 应急）、拆解任务、派发与协调专项 Agent、核对预算口径、整合最终答复 |
| 线路规划师 `route` | 逐日行程骨架、城市顺序、每日节奏、交通衔接 |
| 景点与活动策划师 `attractions` | 景点与活动筛选、预约与门票、开放时间、避坑 |
| 交通与住宿管家 `transport` | 国际/国内航班、城际与市内交通、住宿区域与档次 |
| 餐饮推荐师 `food` | 当地美食、餐厅类型、点餐要点与预算档位 |
| 签证与行前事务专员 `visa` | 签证 / ESTA / EVUS、入境、保险、行前准备（以官方为准） |
| 风险与应急指挥官 `risk` | 安全、天气、健康风险与应急准备 |
| 预算控制师 `budget` | 汇总各专项费用估算，输出人民币明细、总额、人均、是否超预算与压缩建议 |
| 语言与应急沟通顾问 `language` | 把点餐、入境、问路、就医、报警等场景转成可直接说出口的英文，附中文谐音与替代表达 |

**常规规划**：总指挥先用 `skill` 加载随包技能，再按任务并行派发 `route`、`attractions`、`transport`、`food`、`visa`、`risk`、`language` 等专项（用 DSH 原生 `subagent`），等费用估算返回后再派发 `budget`；最后统一口径、去重、核对预算并整合。**实时咨询**：总指挥直接检索，必要时只派发相关专项。**应急**：先输出可执行指令，再按需派发 `risk`、`language`、`transport`、`visa` 等专项；专项未完成会在答复中如实标注，不会把失败说成成功。

最终方案按以下结构输出（可按用户需求裁剪，但不省略关键项）：一句话结论 → 逐日行程 → 景点与活动 → 交通与住宿 → 餐饮推荐 → 签证与行前 → 风险与应急 → 预算表 → 英文沟通卡 → 来源 → 协同过程 → 提示与假设。

## 安装

前置条件：已经安装并可运行 DSH，且网络可以访问 GitHub、Bing RSS、Open-Meteo、Frankfurter 与相关官方页面。请在 **DSH 0.2.2-rc.1 或更新版本** 上使用（本版本只在 `0.2.2-rc.1` 上完成验证）。

推荐新建一个专用 profile（不要直接改正在使用的 `desktop` profile）：

```powershell
# 1) 初始化一个带 Web UI 的独立 profile（PowerShell 用 > $null；bash 用 > /dev/null）
dsh --profile us-travel-team --from-default-profile web --dump-config > $null

# 2) 安装本预设（从 Release 下载 tgz）
dsh plugin --profile us-travel-team add "https://github.com/YXpy86/us-travel-team-dsh-agent/releases/download/v1.0.0/us-travel-team-dsh-agent-1.0.0.tgz"

# 如果第 2 步因网络或 pnpm 策略无法直接使用 URL，可先手动下载
#   https://github.com/YXpy86/us-travel-team-dsh-agent/releases/download/v1.0.0/us-travel-team-dsh-agent-1.0.0.tgz
# 再执行：
#   dsh plugin --profile us-travel-team add ".\us-travel-team-dsh-agent-1.0.0.tgz"

# 3) 启动专用 profile（首次可换端口）
dsh --profile us-travel-team --no-open --port 8788
```

打开 `http://127.0.0.1:8788`，在会话的 Agent 预设中选择 **「美国旅行团专家团」** 即可开始对话。预设名为 `us-travel-team`，与 DSH 自带的 `standard` 等预设共存。

安装后可以这样确认：

```powershell
dsh --profile us-travel-team --dump-config | Select-String "preset-us-travel-team|美国旅行团专家团|providerName: us-travel-team"
```

输出中应出现 `preset-us-travel-team`、`id: us-travel-team`、`name: 美国旅行团专家团`、`providerName: us-travel-team`。

卸载：

```powershell
dsh plugin --profile us-travel-team remove @us-travel-team/dsh-agent
```

或直接删除 `profiles/us-travel-team/` 目录（不会影响其他 profile）。如果只想更新，重新执行 `dsh plugin --profile us-travel-team add <新版本 tgz>` 后重启该 profile。

## 使用示例

在 DSH 对话框中直接输入自然语言即可，不需要填表：

```text
我们两个人想去加州玩 7 天，总预算 3 万元，想轻松一点，包含优胜美地，帮我们安排一下。
现在去美国需要 EVUS 吗？费用多少？中国护照可以走 ESTA 吗？
我刚刚被人抢东西了，护照和钱包都没了，现在在洛杉矶，该怎么办？
我在洛杉矶一家餐厅，想点麻婆豆腐但不会说英文，怎么表达？
我花生过敏，点餐时怎么说才安全？
航班取消了，我滞留在旧金山，接下来怎么处理？
```

**关于密钥**：使用 DSH 预设不需要为本插件单独填写 API Key，它会沿用你在 DSH 中已经配置好的模型与联网工具。只有脱离 DSH、单独运行随包 CLI 时，才需要配置 `DEEPSEEK_API_KEY`（见下文）。

**关于输入边界**：请勿输入护照号、银行卡号、密码等敏感信息。插件本身不收集或持久化数据；对话记录由 DSH 按你使用的 profile 管理。输入会发送给你配置的模型服务，联网检索会访问公开数据源。

## 联网与信息时效

- **常规规划与实时咨询**：总指挥和专项 Agent 在本次对话中调用 `web_search` / `web_fetch`，优先官方来源（使领馆、NPS、联邦公报、官方票务/气象/交通部门等），正文用 `[S#]` 标注来源，并给出检索时间；可用时同时标注来源发布时间或抓取时间。
- **官方页面抓取**：签证/ESTA/EVUS、国家公园门票与年票、入境政策等主题会直接抓取官方页面正文并摘录关键段落，而不是只凭模型记忆。安全类应急只以中国驻美使馆领事保护官方页为来源。
- **点餐 / 表达类应急**：按通用表达与常识作答，不发起网页检索，并明确写「本题不依赖实时网页信息，未进行联网检索」。
- **无法联网或来源不足**：会明确说明「本次未能联网 / 未检索到可靠实时信息」，并区分「实时事实」与「经验性估算」，给出官方查询渠道；不会把旧知识包装成最新数据。
- **已知限制**：
  - Bing RSS 对部分中文口语查询会返回百科、游戏等无关页面。产品会尽量改写查询、优先官方来源并在回答中提示核实，但外部搜索源的质量无法完全控制，请结合「来源」列表判断。
  - `travel.state.gov` 等部分官方站点可能返回 403 或反爬页面；遇到时回答会标注「以官方/领馆为准（待核实）」，而不是编造数据。
  - 汇率来自 Frankfurter/ECB 参考汇率，不是银行成交价；天气来自 Open-Meteo 预报，可能变化。
  - 航班、门票、餐厅营业时间等以官方或预订平台为准；本插件不提供订票、支付或预约服务。

## 随包技能与 CLI 兜底

安装本预设后，`skills/us-travel-team/` 会作为 `us-travel-team` 技能出现在 DSH 技能目录中，总指挥会在开始时加载它；技能文档包含角色分工、流程、输出规范与降级规则。

如果希望脱离 DSH，在终端里独立运行同一套规划引擎（例如脚本化、离线自检或接入其他宿主）：

```powershell
cd skills/us-travel-team
Copy-Item .env.example .env          # 填入 DEEPSEEK_API_KEY
node scripts/travel-team.mjs --selftest
node scripts/travel-team.mjs --plan --destination "加州" --people 2 --budget 30000 --days 7 --message "想轻松一点，含优胜美地"
node scripts/travel-team.mjs --ask "今天美元兑人民币汇率是多少？"
node scripts/travel-team.mjs --emergency "在洛杉矶餐厅想点麻婆豆腐但不会说英文"
```

- 随包 CLI 零运行时依赖，需要 Node.js ≥ 20；默认模型 `deepseek-chat`，可用 `DEEPSEEK_MODEL`、`DEEPSEEK_BASE_URL` 覆盖；超时与输入上限见 `.env.example`。
- CLI 的联网来源为 Bing RSS、Open-Meteo、Frankfurter 与官方页面抓取；不配置 `DEEPSEEK_API_KEY` 时，汇率/天气查询与 `--selftest` 仍可使用，需要模型的功能会返回受控错误 `LLM_NOT_CONFIGURED`。
- 同一个 Release 还附有自包含技能包 `us-travel-team-skill-1.0.0.zip`（`SKILL.md` + `references/` + `scripts/`），可解压到支持 Agent Skills 的宿主的技能目录，或直接当作命令行工具使用。

## 验证与质量

- 完整验收摘要见 [docs/VERIFICATION.md](https://github.com/YXpy86/us-travel-team-dsh-agent/blob/main/docs/VERIFICATION.md)。
- 发布包提供 `SHA256SUMS.txt`，与 Release 资产放在一起；下载后请校验。
- 2026-12-15 发布后已在隔离 `DSH_HOME` 中实测：按上文第 2 步从 Release URL 安装成功（pnpm 下载并写入 `@us-travel-team/dsh-agent 1.0.0`），`--dump-config` 含本预设，且在 web 组合中与 `standard` 共存；未触碰真实 `desktop` profile。
- 本版本在冻结前通过了 25 例全量端到端矩阵（25/25）与 6 项协议/健壮性检查；针对用户反馈新增「口语化被抢」场景及预算口径一致性加强后，完成定向 6 例回归与独立探针验证（详见验证文档中的范围说明）。修复后未重新执行全量 26 例，本文档不把定向回归表述为全量重跑。

## 限制与免责声明

- **仅面向美国目的地**（含夏威夷、阿拉斯加、波多黎各等美国州/领土）；非美国目的地会如实说明服务范围。
- 规划中的价格、票价、开放时间、签证与入境政策是「实时检索 + 模型整理」的结果，可能滞后或有误；出行前请以官方渠道和预订平台为准。签证与入境内容不构成法律意见。
- 应急答复用于争取时间与提供沟通模板，**不能替代** `911`、现场工作人员、医生、使领馆或保险公司；人身危险请先拨打 `911`，并联系中国外交部全球领事保护与服务应急热线 `+86-10-12308`（备用号码 `+86-10-65612308`）。
- 模型回答存在不确定性；`来源`、检索时间、协同过程与「待核实」标注用于判断时效与置信度。自动测试无法覆盖所有语义等价表述，验收结果有明确范围。
- 外部数据源与 DSH 版本都可能变化；升级 DSH 或更换网络环境后，请重新验证。本插件只在 DSH `0.2.2-rc.1` 上完成过安装与组合验证，其他版本未验证。

## 仓库结构

```text
.
├─ package.json            # npm 身份、dsh.bundle.patch、repository 等
├─ cordis.patch.yml        # 新增 preset-us-travel-team（order 50）及插件组合
├─ skills/us-travel-team/  # SKILL.md、references/、scripts/（自包含 core 与 CLI）、.env.example
├─ docs/VERIFICATION.md    # 验收摘要、范围与已知限制
├─ README.md
└─ LICENSE
```

## 许可

MIT，见 [LICENSE](./LICENSE)。本项目与 DeepSeek、美国国家公园管理局、中国驻美使领馆及其他提及的机构无隶属或背书关系。
