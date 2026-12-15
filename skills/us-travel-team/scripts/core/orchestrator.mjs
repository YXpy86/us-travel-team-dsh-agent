// 总指挥编排器：意图识别 → 实时检索 → 专项 Agent 协同 → 预算复核 → 总指挥整合。
// 常规规划、实时咨询、旅途应急共用同一套输入、实时信息与输出契约。
import crypto from 'node:crypto'
import {
  AGENTS, AGENT_MAP, PLAN_AGENT_IDS, specialistMessages, budgetMessages, synthesisMessages, infoMessages,
} from './agents.mjs'
import { researchLive, evidenceText, localTimeText, classifyTopic, isOfficial, weatherBrief } from './search.mjs'
import { chat, chatJSON, LlmError, llmErrorInfo } from './llm.mjs'
import { getConfig, isLlmConfigured, VERSION } from './config.mjs'

export class TeamError extends Error {
  constructor(message, code = 'INVALID_INPUT', status = 400, hint = '') {
    super(message)
    this.name = 'TeamError'
    this.code = code
    this.status = status
    this.hint = hint
  }
}

const nowIso = () => new Date().toISOString()
const round = (n) => Math.round(Number(n) || 0)
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s }

const US_RE = /美国|加州|加利福尼亚|美西|美东|西海岸|东海岸|纽约|洛杉矶|旧金山|圣地亚哥|圣迭戈|拉斯维加斯|西雅图|波士顿|华盛顿|夏威夷|檀香山|奥兰多|迈阿密|芝加哥|费城|优胜美地|黄石|大峡谷|阿拉斯加|关岛|塞班|好莱坞|硅谷|1号公路|66号公路/
const PLACE_RE = /(美国(?:西海岸|东海岸|西部|东部|全境)?|加州|加利福尼亚|美西|美东|西海岸|东海岸|纽约|洛杉矶|旧金山|圣地亚哥|圣迭戈|拉斯维加斯|西雅图|波士顿|华盛顿|夏威夷|檀香山|奥兰多|迈阿密|芝加哥|费城|优胜美地|黄石|大峡谷|阿拉斯加|关岛|塞班)/

const CN_NUM = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 }
function cnToInt(s) {
  if (/^\d+$/.test(s)) return Number(s)
  if (s === '十') return 10
  if (s.length === 1 && CN_NUM[s] !== undefined) return CN_NUM[s]
  const m = s.match(/^([一二两三四五六七八九])?十([一二三四五六七八九])?$/)
  if (m) return (m[1] ? CN_NUM[m[1]] : 1) * 10 + (m[2] ? CN_NUM[m[2]] : 0)
  return NaN
}

function extractDestination(message, fields) {
  const explicit = String(fields.destination ?? '').trim()
  if (explicit) return clip(explicit.replace(/(旅行|旅游|自由行|行程|玩|攻略|深度游)$/g, '').trim() || explicit, 40)
  const msg = message || ''
  const known = msg.match(PLACE_RE)
  if (known) return known[1]
  const m = msg.match(/(?:去|到|在|飞往|前往)\s*([\u4e00-\u9fa5A-Za-z]{2,10}?)(?=旅行|旅游|自由行|玩|度蜜月|出差|留学|探亲|，|,|。|；|;|！|!|？|\?|\s|$)/)
  if (m) {
    const d = m[1].replace(/(旅行|旅游|自由行)$/g, '')
    if (d && !/^(餐厅|酒店|机场|美国|这里|那里|国外|境外)$/.test(d)) return clip(d, 40)
    if (d === '美国') return '美国'
  }
  return ''
}

function extractPeople(message, fields) {
  if (fields.people !== undefined && fields.people !== null && String(fields.people).trim() !== '') {
    const n = Number(String(fields.people).replace(/[^\d.]/g, ''))
    if (!Number.isFinite(n) || n < 1) return { value: null, issue: '出行人数需要是 1–30 的整数' }
    if (n > 30) return { value: null, issue: '单次规划最多支持 30 人；更多人请拆分成小团或联系定制' }
    return { value: Math.round(n) }
  }
  const msg = message || ''
  let m = msg.match(/(\d{1,3}|[一二两三四五六七八九十]{1,3})\s*(?:个)?(?:人|位|口|成人|大人|游客|旅客)/)
  if (!m) m = msg.match(/一家\s*(\d{1,3}|[一二两三四五六七八九十]{1,3})\s*口/)
  if (m) {
    const n = cnToInt(m[1])
    if (Number.isFinite(n) && n >= 1) {
      if (n > 30) return { value: null, issue: '单次规划最多支持 30 人；更多人请拆分成小团或联系定制' }
      return { value: n }
    }
  }
  if (/夫妻|情侣|两口子|二人世界/.test(msg)) return { value: 2 }
  if (/独自|一个人|单人|自己去/.test(msg)) return { value: 1 }
  return { value: null }
}

function extractDays(message) {
  const msg = message || ''
  if (/两周|2\s*周|两个星期/.test(msg)) return 14
  if (/一周|1\s*周|一个星期|一星期/.test(msg)) return 7
  if (/半个月/.test(msg)) return 15
  let m = msg.match(/(\d{1,2})\s*天/)
  if (!m) m = msg.match(/([一二两三四五六七八九十]{1,3})\s*天/)
  if (m) {
    const n = cnToInt(m[1])
    if (Number.isFinite(n) && n >= 1) return n
  }
  m = msg.match(/(\d{1,2})\s*日游/)
  if (m) return Number(m[1])
  return null
}

function parseMoney(numStr, unit = '') {
  const u = String(unit || '').toLowerCase()
  let mult = 1
  if (/万|w/.test(u)) mult = 10000
  else if (/千|k/.test(u)) mult = 1000
  const usd = /美元|美金|usd|\$/.test(u)
  return { amount: Math.round(Number(numStr) * mult), currency: usd ? 'USD' : 'CNY' }
}

function extractBudget(message, fields) {
  if (fields.budget !== undefined && fields.budget !== null && String(fields.budget).trim() !== '') {
    const raw = String(fields.budget).replace(/[,，\s]/g, '')
    const m = raw.match(/^(\d+(?:\.\d+)?)\s*(万|w|W|千|k|K)?\s*(美元|美金|USD|\$|元|块|人民币|RMB|CNY)?$/)
    if (!m) return { raw: null, issue: '预算需要填写数字（人民币，全团合计），如 30000' }
    const p = parseMoney(m[1], (m[2] || '') + (m[3] || ''))
    if (!(p.amount > 0)) return { raw: null, issue: '预算需要大于 0' }
    return { raw: p }
  }
  const msg = message || ''
  let m = msg.match(/(?:总预算|预算|花费|费用|准备花|打算花|预计花)[^\d]{0,10}?(\d+(?:\.\d+)?)\s*(万|w|W|千|k|K)?\s*(美元|美金|USD|\$|元|块|人民币|RMB|CNY)?/)
  if (!m) m = msg.match(/(\d+(?:\.\d+)?)\s*(万|w|W)\s*(?:元|块|人民币)?/)
  if (!m) return { raw: null }
  const unit = (m[2] || '') + (m[3] || '')
  const p = parseMoney(m[1], unit)
  if (!(p.amount > 0)) return { raw: null, issue: '预算需要大于 0' }
  if (/人均|每人|一个人/.test(msg) && p.currency === 'CNY') p.perPerson = true
  return { raw: p }
}

function extractStartDate(message) {
  const m = (message || '').match(/(\d{4}年)?\d{1,2}月\d{1,2}[日号]|\d{4}-\d{1,2}-\d{1,2}|圣诞节|感恩节|春节|暑假|寒假|国庆|下周|这周末|本周末/)
  return m ? m[0] : ''
}

function defaultDays(dest) {
  if (/夏威夷|檀香山/.test(dest)) return 8
  if (/纽约|华盛顿|波士顿|费城|美东|东海岸/.test(dest)) return 8
  if (/加州|加利福尼亚|美西|西海岸|洛杉矶|旧金山|圣地亚哥|圣迭戈|拉斯维加斯|优胜美地/.test(dest)) return 10
  if (/美国/.test(dest)) return 12
  return 7
}

export function detectIntent(message, parsed) {
  const m = message || ''
  // 现有安全关键词（保持原有覆盖）
  const emergencyBase = /(被偷|被盗|被抢|遭抢|抢劫|护照.{0,4}(丢|不见|遗失)|(丢|遗失).{0,4}护照|钱包.{0,6}(丢|被偷|不见)|行李.{0,4}(丢|不见|被拿)|受伤|流血|骨折|昏迷|发烧|生病|腹痛|腹泻|食物中毒|急诊|救护车|医院|报警|911|车祸|追尾|走失|迷路|航班.{0,6}(取消|延误|停飞|改签)|滞留|被拒|遣返|山火|地震|火警|紧急|救命|求助|突发|被诈骗|被骗|吵架|纠纷|被歧视|被骚扰|被抢|丢东西)/.test(m)
  // 口语化/被动语态的劫盗与人身安全说法：
  // 「我刚刚被人抢东西了」「有人抢我手机」「我手机丢了」「我的包被抢了」「被人打了一拳」等。
  // 注意：Bing RSS 对整句口语检索极不靠谱，必须先在意图层识别为应急，不能落入普通实时咨询。
  const emergencyExtra = /(?:被人|有人|遭人|给人|让人)[^，。！？,.!?]{0,4}(?:抢|偷|盗|劫|打(?!扰|听|电话|字|印|发|开|通|算|卡|工|车|扫|折|扮|包|点|呼|击|游戏)|袭击|攻击|骗)|(?:抢|偷|盗|劫)(?:走|了|掉)?(?:我|我们)?(?:的)?(?:东西|财物|手机|钱包|背包|手提包|包|护照|证件|行李|现金|钱)|(?:手机|钱包|背包|手提包|双肩包|挎包|护照|证件|行李|现金|财物)(?:被抢|被偷|被盗|丢了|不见了)|(?:我的|我们)?包(?:被抢|被偷|被盗|丢了|不见了)|(?:飞车党|扒手|遭劫|被劫|抢劫|抢夺|晕倒|晕厥|休克|抽搐|呼吸困难|胸痛|大出血|摔伤|滑倒|扭伤|烫伤|遇袭|遭袭|被袭击|被攻击|被跟踪|被威胁|被骚扰|挨打|殴打)/.test(m)
  const emergencyEnglish = /\b(?:robbed|mugged|pickpocketed|assaulted|attacked|ambulance|emergency)\b/i.test(m)
  // 治安/安全类「一般性提问」不是用户正在遭遇的突发事件：如「纽约地铁安全吗？手机被偷的多吗？」
  // 「美国哪些城市容易被抢？」。若不拦截，会被 emergencyBase 的「被偷/被抢」误判为应急，
  // 输出「立刻离开案发地点」等不适用的指令。只有带明确个人遭遇线索时才按应急处理。
  const personalSafetyCue = /(我|我的|我们|同伴|朋友|家人|孩子|老公|老婆|男友|女友|爸妈|父母|同事)[^，。！？,.!?]{0,8}(被抢|被偷|被盗|被劫|被袭击|被打|受伤|丢了|不见了|被骗|被骚扰|被跟踪|被威胁|遭抢|遭窃)|刚刚|刚才|现在.{0,4}(?:怎么办|求助)|救命|救我|帮帮我|紧急求助/.test(m)
  const generalSafetyQuestion = /(安全吗|安全不安全|治安(?:怎么样|如何|好吗|好不好|情况|状况)|危险吗|危不危险|(?:哪些|哪个|哪里|哪儿|什么地方)[^，。！？,.!?]{0,10}(?:容易被抢|容易被偷|容易被骗|危险|不安全|治安)|(?:被偷|被抢|被盗|被骗|被骚扰|被歧视|被跟踪)[^，。！？,.!?]{0,5}(?:的多吗|多不多|多吗|多不多见|常见吗|普遍吗|频发吗|高吗)|犯罪率|小偷多|扒手多|安全提示|安全须知)/.test(m)
  const emergencyStrong = (emergencyBase || emergencyExtra || emergencyEnglish) && !(generalSafetyQuestion && !personalSafetyCue)
  const translation = /(怎么说|怎么表达|不会说|不会讲|怎样说|如何说|英文|英语|发音|读法|念法|谐音|翻译|点菜|点餐|想点|菜单|买单|结账|小费|几分熟|听不懂)/.test(m)
    || (/过敏|素食|不要辣|忌口/.test(m) && /(说|讲|英文|英语|点|餐|菜|吃)/.test(m) && !/规划|行程|路线/.test(m))
  // 安全事件优先于语言求助：如「我被人抢了，英文怎么说」按应急处理（语言顾问仍会给英文短句），
  // 避免被误判成点餐翻译。
  if (emergencyStrong) return { mode: 'emergency', intent: 'safety', topic: 'risk' }
  if (translation) return { mode: 'emergency', intent: 'translation', topic: 'food' }

  const topic = classifyTopic(m)
  const hasShape = Boolean(parsed.destination && parsed.people && parsed.budgetCny)
  const strongPlan = /规划|行程|路线|安排|计划|攻略|自由行|度蜜月|亲子游|行程单|怎么玩|怎么安排|深度游/.test(m) || /玩\s*\d+\s*天/.test(m)
  const infoQuestion = /[?？]|吗|多少|怎么|如何|什么时候|现在|最新|今天|这周|本周|能不能|可以|需要|注意|推荐|多少钱|开放|安全|是否|哪些/.test(m)
  const planningWords = /旅行|旅游|游玩|去美国|玩|度假|蜜月|自由行|行程|规划|路线|安排|预算|天/.test(m)

  if (strongPlan && !(infoQuestion && !/规划|行程|路线|安排|计划|攻略|行程单|怎么玩|深度游/.test(m) && /签证|汇率|天气|门票|预约|要办|需要办/.test(m))) {
    return { mode: 'plan', topic }
  }
  if (hasShape && !infoQuestion) return { mode: 'plan', topic }
  if (topic !== 'general' && (infoQuestion || !planningWords || ['visa', 'fx', 'weather', 'attractions'].includes(topic))) {
    return { mode: 'info', topic }
  }
  if (hasShape) return { mode: 'plan', topic }
  if (planningWords || strongPlan) return { mode: 'plan', topic }
  return { mode: 'info', topic: 'general' }
}

// ---------- 小工具 ----------
function stripH1(s) { return String(s || '').replace(/^\s*#\s+.*$/gm, '').trim() }
function firstLineSummary(md) {
  const line = String(md || '').split(/\r?\n/).map((l) => l.replace(/^[#>\-*\s]+/, '').trim()).find(Boolean) || ''
  return clip(line, 40)
}
function sanitizeCostItems(items) {
  if (!Array.isArray(items)) return []
  return items.slice(0, 14).filter((x) => x && typeof x === 'object').map((x) => {
    const amount = Number(x.amount)
    return {
      category: clip(String(x.category || '其他').replace(/\|/g, '／').trim(), 30) || '其他',
      detail: clip(String(x.detail || '').replace(/\|/g, '／').replace(/\s+/g, ' ').trim(), 90),
      amount: Number.isFinite(amount) ? Math.max(0, Math.min(10_000_000, Math.round(amount))) : 0,
    }
  }).filter((x) => x.amount > 0 || x.category)
}

function normalizeSection(agentId, data, durationMs) {
  const markdown = typeof data?.markdown === 'string' ? data.markdown.trim() : ''
  if (!markdown) throw new LlmError('专项 Agent 返回了空内容', 'LLM_BAD_JSON', 502)
  return {
    id: agentId, ok: true,
    markdown: clip(markdown, 7000),
    costItems: sanitizeCostItems(data.costItems),
    citations: Array.isArray(data.citations) ? data.citations.map(String).slice(0, 15) : [],
    caveats: Array.isArray(data.caveats) ? data.caveats.map(String).map((c) => clip(c, 160)).slice(0, 8) : [],
    durationMs,
  }
}

function failedSection(agentId, err, durationMs) {
  const info = llmErrorInfo(err)
  return {
    id: agentId, ok: false, error: info.message,
    markdown: '',
    costItems: [], citations: [], caveats: [],
    durationMs,
  }
}

function buildTrace(statusMap, summaries, durations) {
  return AGENTS.map((a) => ({
    id: a.id, name: a.name, role: a.role,
    status: statusMap[a.id] || 'skipped',
    durationMs: durations[a.id] || 0,
    summary: summaries[a.id] || (statusMap[a.id] === 'skipped' ? '本次场景未启用' : ''),
  }))
}

function budgetTable(budget) {
  if (!budget) return ''
  const rows = budget.items.map((it) => `| ${it.category} | ${it.detail || '—'} | ${it.amount.toLocaleString('zh-CN')} |`).join('\n')
  const diff = budget.total - budget.budget
  const state = budget.withinBudget
    ? `✅ 在预算内，结余约 **${Math.abs(diff).toLocaleString('zh-CN')} 元**`
    : `⚠️ **超出预算约 ${diff.toLocaleString('zh-CN')} 元**，请参考下方调整建议或提高预算`
  return [
    '## 预算明细（系统按各专项估算核算）',
    '',
    `| 类别 | 估算口径 | 金额（元） |`,
    `|---|---|---:|`,
    rows,
    `| **合计** | **${budget.people} 人，人均约 ${budget.perPerson.toLocaleString('zh-CN')} 元** | **${budget.total.toLocaleString('zh-CN')}** |`,
    '',
    `- 总预算：**${budget.budget.toLocaleString('zh-CN')} 元**（全团合计）；核算总额：**${budget.total.toLocaleString('zh-CN')} 元**；${state}。`,
    budget.note ? `- 预算结论：${budget.note}` : '',
    '- 以上均为估算，不含购物与个人消费；实际价格以预订时为准。',
  ].filter(Boolean).join('\n')
}

function sourcesSection(live, warnings, extraNote = '') {
  if (!live) return ''
  const lines = ['---', '## 在线信息与时效', '']
  if (live.skipped) {
    lines.push(`- 生成时间：**${localTimeText(live.retrievedAt)}**（北京时间）。`)
    lines.push('- 在线状态：**本题不依赖实时网页信息，未进行联网检索**（点餐/表达建议由餐饮与语言专项 Agent 生成，不引用网页来源）。')
  } else {
    lines.push(`- 实时检索时间：**${localTimeText(live.retrievedAt)}**（北京时间）；自动附加，供核对时效。`)
    if (live.online) {
      const onlySeeds = live.sources.length > 0 && live.sources.every((s) => s.seed)
      lines.push(`- 在线状态：已获取 **${live.sources.length}** 条在线来源（${onlySeeds ? '官方页面实时抓取' : `搜索：${live.searchEngine}；天气：Open-Meteo；汇率：Frankfurter/ECB 参考汇率`}）。`)
    } else {
      lines.push('- 在线状态：**本次未能获取在线信息**；请勿把本答复中的时效性内容视为最新事实。')
    }
  }
  if (live.failures?.length) {
    lines.push(`- 检索受限：${clip(live.failures.slice(0, 4).join('；'), 320)}${live.failures.length > 4 ? ' 等' : ''}。`)
  }
  if (live.sources?.length) {
    lines.push('', '### 来源')
    for (const s of live.sources) {
      const title = String(s.title || '未命名来源').replace(/[\[\]]/g, '')
      const url = /^https?:\/\//i.test(String(s.url || '')) ? String(s.url).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')) : ''
      const pub = s.publishedAt ? `发布/更新 ${localTimeText(s.publishedAt)}` : '发布时间未标注'
      const time = `检索 ${localTimeText(s.retrievedAt)}`
      lines.push(`- [${s.id}] ${url ? `[${title}](${url})` : title}（${pub}；${time}）`)
    }
  }
  lines.push('', '### 限制与提醒')
  const ws = (warnings || []).filter(Boolean)
  if (extraNote) lines.push(`- ${extraNote}`)
  if (ws.length) ws.forEach((w) => lines.push(`- ⚠️ ${w}`))
  else lines.push('- 本次实时检索未报告失败项；但实时信息以检索时点为准，仍可能变化，重要决策请以官方渠道复核。')
  lines.push('- 本答复由 AI 与实时信息辅助生成，不构成法律、签证、医疗或安全承诺。紧急情况请拨打美国报警/急救电话 **911**，并联系中国外交部全球领事保护与服务应急热线 **+86-10-12308**。')
  return lines.join('\n')
}

function liveWarnings(live, { mode, topic, destination }) {
  const w = []
  if (!live || live.skipped) return w
  if (live.failures?.length) {
    w.push(`部分实时信息未能获取：${clip(live.failures.slice(0, 3).join('；'), 220)}${live.failures.length > 3 ? ' 等' : ''}。`)
  }
  if (live.weather?.error && live.weather?.ok) w.push(`部分地区天气未获取：${clip(live.weather.error, 120)}。`)
  if (!live.online) {
    w.push('本次未能获取在线信息：以下内容只能作为一般性建议，不能视为最新政策、价格或安全状况；请稍后重试或查询官方渠道。')
  } else if (mode === 'plan' || (mode === 'info' && ['visa', 'attractions', 'transport', 'risk', 'general'].includes(topic)) || (mode === 'emergency')) {
    const official = live.sources.some((s) => (s.kind === 'web' || s.kind === 'fx') && (s.kind === 'fx' || isOfficial(s.url)))
    if (!official) w.push('本次检索未命中官方来源，签证、票价、开放时间、电话等请务必再以官方渠道核实。')
  }
  if (mode === 'plan' && live.weather && !live.weather.skipped && !live.weather.ok) {
    w.push(`天气未获取（${clip(live.weather.error || '未知原因', 80)}），日程请按季节常识预留弹性。`)
  }
  return [...new Set(w)]
}

function makeEmitter(hooks) {
  return (phase, message, statusMap) => {
    if (typeof hooks?.onStatus !== 'function') return
    try {
      hooks.onStatus({
        type: 'status', phase, message,
        // 状态事件只使用 working/done/skipped（与前端、协议测试一致）；降级/系统校准在 trace 与警告中体现为 fallback。
    agents: AGENTS.map((a) => ({ id: a.id, name: a.name, status: statusMap[a.id] === 'fallback' ? 'done' : (statusMap[a.id] || 'skipped') })),
      })
    } catch {}
  }
}

function requireLlm() {
  if (!isLlmConfigured()) {
    throw new TeamError('未配置模型密钥，无法生成规划或应急答复。', 'LLM_NOT_CONFIGURED', 503, '请在项目根目录 .env 中设置 DEEPSEEK_API_KEY 后重启服务；本机已登录 DSH 时也可自动读取。')
  }
}

function makeResult(partial) {
  return {
    id: `t_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    mode: 'info', answer: '', meta: {}, sources: [], trace: [], warnings: [], ...partial,
    meta: {
      generatedAt: nowIso(), retrievedAt: null, online: false, model: getConfig().deepseekModel,
      searchEngine: 'Bing RSS + Open-Meteo + Frankfurter', elapsedMs: 0, liveSummary: '本次未进行联网检索', assumptions: [],
      ...(partial.meta || {}),
    },
  }
}

// ---------- 专项执行 ----------
async function runSpecialist(agentId, ctx, live, extra = '', maxTokens = 2200) {
  const started = Date.now()
  let lastErr = null
  for (let attempt = 0; attempt < 3; attempt++) {
    // JSON 被截断时同样的 token 预算重试往往再次截断：逐次提高输出上限（总预算仍受模型限制保护）。
    const attemptTokens = maxTokens + attempt * 1000
    try {
      const { data } = await chatJSON({ messages: specialistMessages(agentId, ctx, extra), maxTokens: attemptTokens, temperature: 0.35 })
      return normalizeSection(agentId, data, Date.now() - started)
    } catch (e) {
      lastErr = e
      if (process.env.TRAVEL_TEAM_DEBUG === '1') {
        const extraInfo = e?.finishReason ? ` finishReason=${e.finishReason} rawLength=${e.rawLength || 0} tail=${JSON.stringify((e.rawTail || '').slice(-80))}` : ''
        console.error(`[specialist:${agentId}] attempt ${attempt + 1} (maxTokens=${attemptTokens}) failed: ${e?.code || ''} ${e?.message || e}${extraInfo}`)
      }
      if (e?.code === 'LLM_NOT_CONFIGURED' || e?.code === 'LLM_TIMEOUT') break
      if (attempt < 2) continue
    }
  }
  return failedSection(agentId, lastErr || new LlmError('未知错误'), Date.now() - started)
}

async function runBudget(ctx, sections, extra = '') {
  const started = Date.now()
  let lastErr = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const msgs = budgetMessages(ctx, sections)
      if (extra) msgs[1].content += `\n\n${extra}`
      const { data } = await chatJSON({ messages: msgs, maxTokens: 2000 + attempt * 800, temperature: 0.25 })
      const section = normalizeSection('budget', data, Date.now() - started)
      if (process.env.TRAVEL_TEAM_DEBUG === '1') {
        const sum = (section.costItems || []).reduce((a, b) => a + b.amount, 0)
        console.error(`[budget${extra ? '·retry' : ''}] costItems=${JSON.stringify(section.costItems)} sum=${sum} markdown=${JSON.stringify((section.markdown || '').slice(0, 240))}`)
      }
      return section
    } catch (e) {
      lastErr = e
      if (e?.code === 'LLM_NOT_CONFIGURED' || e?.code === 'LLM_TIMEOUT') break
      if (attempt === 0) continue
    }
  }
  return failedSection('budget', lastErr || new LlmError('未知错误'), Date.now() - started)
}

// 预算兜底校准：预算控制师多次复核后仍超预算时，只对弹性项目做透明下调，
// 不修改国际机票/签证/保险等刚性项目；若刚性项目本身就超预算，则如实保留超支结论。
function fitBudgetToCap(items, cap) {
  const sum = (arr) => arr.reduce((a, b) => a + b.amount, 0)
  const before = sum(items)
  if (before <= cap) return null
  const protectedRe = /国际机票|往返|签证|ESTA|保险/
  const rules = [
    { re: /应急|备用/, cut: 1 },
    { re: /购物|纪念|伴手礼|特产/, cut: 1 },
    { re: /门票|活动/, cut: 0.35 },
    { re: /住宿|酒店|民宿/, cut: 0.25 },
    { re: /餐饮|餐食|美食|吃饭/, cut: 0.2 },
    { re: /市内交通|城际交通|租车|加油|停车/, cut: 0.1 },
  ]
  const out = items.map((x) => ({ ...x, _orig: x.amount, _changed: false }))
  let total = before
  const reduce = (it, target) => {
    const newAmount = Math.max(0, Math.round(target))
    if (newAmount >= it.amount) return
    total -= it.amount - newAmount
    it.amount = newAmount
    it._changed = true
  }
  for (const rule of rules) {
    for (const it of out) {
      if (total <= cap) break
      if (it._changed || protectedRe.test(it.category)) continue
      if (!rule.re.test(it.category)) continue
      reduce(it, Math.max(it.amount * (1 - rule.cut), it.amount - (total - cap)))
    }
  }
  // 仍不足：对剩余弹性项目按当前金额比例下调
  if (total > cap) {
    const flex = out.filter((it) => !protectedRe.test(it.category) && it.amount > 0)
    const flexSum = flex.reduce((a, b) => a + b.amount, 0)
    const need = total - cap
    if (flexSum > 0 && need <= flexSum) {
      for (const it of flex) reduce(it, Math.max(0, it.amount - (it.amount / flexSum) * need))
    }
  }
  // 取整误差修正
  let guard = 0
  while (total > cap && guard++ < 40) {
    const it = out.filter((x) => !protectedRe.test(x.category) && x.amount > 0).sort((a, b) => b.amount - a.amount)[0]
    if (!it) break
    reduce(it, it.amount - Math.min(it.amount, total - cap))
  }
  if (total > cap) return null
  const cleaned = out.filter((x) => x.amount > 0).map(({ _orig, _changed, ...it }) => ({
    ...it,
    detail: _changed ? clip(`${it.detail || ''}；系统按预算上限校准，原估算 ${_orig} 元`, 90) : it.detail,
  }))
  return { items: cleaned, total: sum(cleaned), before }
}

function reconcileBudgetNote(bSection, budget, ctx, adjusted) {
  const money = (n) => Number(n).toLocaleString('zh-CN')
  const gap = budget.budget - budget.total
  const canonical = budget.withinBudget
    ? `系统核算：总额约 ${money(budget.total)} 元（人均约 ${money(budget.perPerson)} 元），在总预算 ${money(budget.budget)} 元以内（结余约 ${money(Math.abs(gap))} 元）。`
    : `系统核算：总额约 ${money(budget.total)} 元（人均约 ${money(budget.perPerson)} 元），超出总预算 ${money(budget.budget)} 元约 ${money(Math.abs(gap))} 元。`
  if (adjusted) return `${canonical}预算控制师原始明细合计 ${money(adjusted.before)} 元，超出预算；系统已对住宿、餐饮、活动、交通等弹性项目按预算上限校准（必要时将备用金/购物压至 0，明细中已标注原估算），请以实际预订价格为准。`
  // 超预算时只保留系统核算结论：专项文字常来自「压缩后明细」口径，可能与含机票/签证的明细冲突。
  if (!budget.withinBudget) return canonical
  const raw = String(bSection?.markdown || '').trim().replace(/\s*\n+\s*/g, ' ')
  if (!raw) return canonical
  const saysExcludeRigid = /不(?:包)?含(?:国际|往返)?机票|不(?:包)?含签证|不(?:包)?含国际|仅(?:含|覆盖)落地|本地口径|落地后(?:的)?(?:吃住行|花费)/.test(raw)
  const hasRigid = (budget.items || []).some((i) => /国际机票|往返|签证|ESTA|保险/.test(i.category))
  if (saysExcludeRigid && hasRigid) return `${canonical}（预算控制师文字说明称不含机票/签证，与明细项目不一致，已按系统核算结果校正；明细见上表。）`
  const claimed = [...raw.matchAll(/(?:总额|合计|总计|总费用|总花费)\s*(?:约|大约|约为|为|是|[:：])?\s*[¥￥]?\s*([0-9][0-9,]{2,})/g)]
    .map((m) => Number(m[1].replace(/,/g, '')))
  const numberConflict = claimed.some((n) => Math.abs(n - budget.total) > 50)
  const saysOver = /超出预算|超支|预算不足|存在缺口|无法覆盖|高于预算/.test(raw)
  const saysWithin = /(?:在|控制在|低于|不超过|未超出|未超过)预算|未超支|不超支/.test(raw)
  const positionConflict = budget.withinBudget ? saysOver : (saysWithin && !saysOver)
  if (numberConflict || positionConflict) return `${canonical}（预算控制师文字结论与明细加总不一致，已按系统核算结果校正；明细见上表。）`
  return `${canonical}${clip(raw, 420)}`
}

// 确定性清理「预算不含机票/签证」的口径矛盾（F13b）：
// 只在预算明细确实含对应刚性项时改写，避免把「不含跨洲机票/不含购物」这类正常表述误伤。
export function sanitizeBudgetClaims(text, budget) {
  let t = String(text || '')
  if (!t) return t
  const items = Array.isArray(budget?.items) ? budget.items : []
  const labelOf = (it) => `${it?.category || ''} ${it?.label || ''} ${it?.name || ''} ${it?.item || ''}`
  const detailOf = (it) => `${it?.detail || ''} ${it?.note || ''}`
  const amountOf = (it) => Number(it?.amount) || 0
  const hasFlight = items.some((it) => /机票|航班/.test(labelOf(it)) && amountOf(it) > 0)
  const hasVisa = items.some((it) => /签证|EVUS|ESTA/.test(labelOf(it)) && amountOf(it) > 0 && !/未计入|未含|不含/.test(detailOf(it)))
  if (hasFlight) {
    // ①「预算/总额/费用/方案…不含/不包含…机票」→「…已含…机票」；但「不含跨洲/国内/城际机票」是分项说明，保留
    t = t.replace(/(预算|总预算|总额|费用|方案|全团)([^。；;\n]{0,16}?)不(?:包)?含([^。；;，,\n]{0,8}?)机票/g, (m, a, b2, c) => (/跨洲|国内|城际|内陆|境内/.test(c) ? m : `${a}${b2}已含${c}机票`))
    // ② 无预算词但明确指向国际/往返机票：「这 1.6 万元不含国际往返机票 / 报价不包含国际机票」→「已含…」
    t = t.replace(/不(?:包)?含([^。；;，,\n]{0,8}?)((?:国际|往返)[^。；;，,\n]{0,4}?)机票/g, '已含$1$2机票')
    // ③ 括号说明：「国际机票（不含在本预算内，需另行安排）」→「国际机票（已计入预算）」
    t = t.replace(/((?:国际|往返)[^。；;，,\n]{0,4})?机票（[^）]{0,24}?(?:不含在本预算|不含在预算|不在[^）]{0,4}预算|需另行|另行安排|另计)[^）]*）/g, (m, p1) => `${p1 || ''}机票（已计入预算）`)
    // ④ 改口：「若(预算)需含/含(包含)机票」→「若票价上涨」；「机票是否另计」→「机票价格」
    t = t.replace(/若(?:预算)?(?:需)?(?:包)?含(?:国际|往返)?机票/g, '若票价上涨')
    t = t.replace(/机票是否(?:另计|另行安排|另行预算|不含)/g, '机票价格')
    // ⑤ 正文：「机票…不含在本预算/需另行/另计」→「机票…已计入预算」
    t = t.replace(/(机票[^。；;\n]{0,8}?)(?:不含在本预算|不含在预算|不在[^。；;\n]{0,4}预算|需另行安排|需另行|另行安排|另行预算|另计)/g, '$1已计入预算')
  }
  if (hasVisa) {
    t = t.replace(/(预算|总预算|总额|费用|方案|全团)([^。；;\n]{0,16}?)不(?:包)?含([^。；;，,\n]{0,10}?)(签证|EVUS)/g, '$1$2已含$3$4')
    t = t.replace(/不(?:包)?含([^。；;，,\n]{0,8}?)(签证|EVUS)/g, '已含$1$2')
    t = t.replace(/((?:签证|EVUS)[^。；;，,\n]{0,4}?)（[^）]{0,24}?(?:不含在本预算|不含在预算|不在[^）]{0,4}预算|需另行|另行安排|另计)[^）]*）/g, '$1（已计入预算）')
    t = t.replace(/((?:签证|EVUS)[^。；;\n]{0,8}?)(?:不含在本预算|不含在预算|不在[^。；;\n]{0,4}预算|需另行安排|需另行|另行安排|另行预算|另计)/g, '$1已计入预算')
  }
  return t
}

function computeBudget(budgetSection, sections, ctx) {
  const people = Math.max(1, ctx.people || 1)
  let items = []
  if (budgetSection?.ok && budgetSection.costItems?.length) {
    items = budgetSection.costItems.filter((x) => !/合计|总计|总额|总预算/.test(x.category))
  }
  let usedFallback = false
  if (items.length === 0) {
    usedFallback = true
    const flat = []
    for (const s of sections) {
      for (const it of s.costItems || []) flat.push({ ...it })
    }
    items = flat
    const base = items.reduce((a, b) => a + b.amount, 0)
    if (base > 0) items.push({ category: '应急备用金', detail: '按其他费用约 8% 预留', amount: Math.round(base * 0.08) })
  }
  const total = items.reduce((a, b) => a + b.amount, 0)
  return {
    currency: 'CNY', items, total, perPerson: Math.round(total / people), budget: ctx.budgetCny, people,
    withinBudget: total <= ctx.budgetCny,
    note: budgetSection?.ok ? budgetSection.markdown : '预算控制师本次未能完成，以上为系统按各专项估算自动汇总的结果，仅供参考。',
    usedFallback,
  }
}

function assemblePlan(ctx, sections, budget) {
  const get = (id) => sections.find((s) => s.id === id)
  const parts = []
  parts.push('## 行程总览', '')
  parts.push(`- 目的地：**${ctx.destination}**；行程：**${ctx.days} 天**；出行：**${ctx.people} 人**；总预算：**${ctx.budgetCny.toLocaleString('zh-CN')} 元**。`)
  parts.push(`- 路线与节奏：${firstLineSummary(get('route')?.markdown) || '见逐日行程'}。`)
  parts.push(`- 预算核算：总额约 **${budget.total.toLocaleString('zh-CN')} 元**（人均约 ${budget.perPerson.toLocaleString('zh-CN')} 元），${budget.withinBudget ? '在预算内' : '超出预算，详见预算明细与建议'}。`)
  parts.push('- 说明：费用均为估算；时效信息来自本次联网检索，检索时间与来源见文末。', '')
  const map = [['route', '逐日行程'], ['attractions', '景点与活动'], ['transport', '交通与住宿'], ['food', '餐饮推荐'], ['visa', '签证与行前事项'], ['risk', '风险与应急']]
  for (const [id, title] of map) {
    const s = get(id)
    parts.push(`## ${title}`, '')
    parts.push(s?.ok ? s.markdown : `（${AGENT_MAP[id].name}本次未能完成${s?.error ? '：' + s.error : ''}；该部分暂缺，请稍后重试或补充信息。）`, '')
  }
  return parts.join('\n').trim()
}

function assembleEmergency(ctx, sections) {
  const get = (id) => sections.find((s) => s.id === id)
  const lead = get('lead')
  const parts = []
  parts.push('## 先这样做', '')
  parts.push(ctx.intent === 'translation'
    ? '先别紧张：把下面加粗的英文句子直接给店员看或读出来；如果对方没听懂，可以用备用句或指着菜单。'
    : '先确保人身安全：离开危险环境，必要时立即拨打 911；下面按优先顺序给出可执行步骤。', '')
  if (lead?.ok && lead.markdown) parts.push(lead.markdown, '')
  for (const id of ['language', 'risk', 'food']) {
    const s = get(id)
    if (!s || (!s.ok && !s.markdown)) continue
    parts.push(`## ${AGENT_MAP[id].name}的建议`, '', s.ok ? s.markdown : `（${AGENT_MAP[id].name}本次未能完成，请参考其他专项。）`, '')
  }
  return parts.join('\n').trim()
}

// ---------- 各场景 ----------
async function buildClarify(ctx, live, missing, issueNotes) {
  const title = '还需要一点信息'
  const parts = []
  parts.push(`为了给你一份能直接执行的方案，还差这些信息：`, '')
  if (missing.includes('destination')) parts.push('- **目的地**：具体到城市或区域，例如「洛杉矶+旧金山」「纽约」「加州 7 天」。')
  if (missing.includes('people')) parts.push('- **出行人数**：例如 2 人、3 人（最多 30 人）。')
  if (missing.includes('budget')) parts.push('- **总预算**：全团合计的人民币金额，例如 30000 或 3 万；如果是美元预算，请注明「美元」。')
  issueNotes.forEach((n) => parts.push(`- ${n}`))
  parts.push('', '你可以直接在页面的「目的地 / 出行人数 / 预算」栏填写，或在输入框里用一句话补充，例如：', '', '> 帮我规划加州 10 天行程，2 人，总预算 3 万元，想轻松一点。')
  parts.push('', '补充后我会立即让线路、景点、交通住宿、餐饮、签证、风险等专项 Agent 并行开工。')
  return {
    answer: `# ${title}\n\n${parts.join('\n')}`,
    mode: 'clarify', warnings: [], trace: buildTrace({ lead: 'done' }, { lead: '需要补充关键信息，暂未分派专项任务' }, {}),
  }
}

async function handlePlan(ctx, live, emit) {
  const statusMap = { lead: 'working', route: 'working', attractions: 'working', transport: 'working', food: 'working', visa: 'working', risk: 'working', budget: 'working', language: 'skipped' }
  const durations = {}
  const summaries = {}
  const t0 = Date.now()
  ctx.evidence = evidenceText(live)
  const active = PLAN_AGENT_IDS
  emit('agents', `总指挥已拆解任务，${active.length} 位专项 Agent 并行处理中（预算控制师待汇总）…`, statusMap)

  const tasks = active.map((id) => runSpecialist(id, ctx, live).then((s) => {
    durations[id] = s.durationMs
    statusMap[id] = s.ok ? 'done' : 'fallback'
    summaries[id] = s.ok ? firstLineSummary(s.markdown) : `降级：${clip(s.error || '调用失败', 40)}`
    emit('agents', s.ok ? `${AGENT_MAP[id].name}已完成` : `${AGENT_MAP[id].name}暂时不可用，已降级`, statusMap)
    return s
  }))
  const sections = await Promise.all(tasks)
  const okCount = sections.filter((s) => s.ok).length
  if (okCount === 0) {
    const first = sections[0]
    throw new TeamError(`专项 Agent 均未能完成${first?.error ? '：' + first.error : ''}`, 'LLM_FAILED', 502, '请检查 DEEPSEEK_API_KEY / 网络 / 余额后重试。')
  }

  // 预算控制师
  let budget = null
  emit('agents', '预算控制师正在汇总各项费用、核对预算上限…', statusMap)
  let bSection = await runBudget(ctx, sections)
  durations.budget = bSection.durationMs
  let adjusted = null
  if (bSection.ok) {
    let calc = computeBudget(bSection, sections, ctx)
    for (let round = 0; round < 2 && calc.total > ctx.budgetCny; round++) {
      const itemLines = calc.items.map((i) => `${i.category} ${i.amount}`).join('、')
      const extra = `【系统复核：第 ${round + 1} 次】你当前 costItems 逐项合计 = ${calc.total} 元（${itemLines}），超过用户总预算 ${ctx.budgetCny} 元，超出 ${calc.total - ctx.budgetCny} 元。必须把合计压到 ≤ ${ctx.budgetCny} 元：优先把应急备用金降为 0、住宿降档、减少付费活动、餐饮与市内交通从简；不要遗漏大项，不要编造价格，不要在 costItems 里放合计行。输出前请重新逐项相加核对；若刚性费用确实无法覆盖，须在 markdown 明确说明缺口与最低可行预算。`
      const b2 = await runBudget(ctx, sections, extra)
      durations.budget += b2.durationMs
      if (b2.ok) {
        const calc2 = computeBudget(b2, sections, ctx)
        if (calc2.total < calc.total) { bSection = b2; calc = calc2 }
      }
    }
    if (calc.total > ctx.budgetCny) {
      const fitted = fitBudgetToCap(calc.items, ctx.budgetCny)
      if (fitted) {
        calc = {
          ...calc, items: fitted.items, total: fitted.total, perPerson: Math.round(fitted.total / Math.max(1, ctx.people)),
          withinBudget: true, systemAdjusted: true,
        }
        adjusted = { before: fitted.before, after: fitted.total }
      }
    }
    budget = calc
  } else {
    budget = computeBudget(null, sections, ctx)
  }
  budget.note = budget.usedFallback
    ? '预算控制师本次未能完成，以上为系统按各专项估算自动汇总的结果，仅供参考。'
    : sanitizeBudgetClaims(reconcileBudgetNote(bSection, budget, ctx, adjusted), budget)
  const cleanBudgetText = (txt, where) => {
    const out = sanitizeBudgetClaims(txt, budget)
    if (out !== txt && process.env.TRAVEL_TEAM_DEBUG === '1') console.log(`[budget-claim] ${where} 已清理: ${clip(String(txt), 110)} => ${clip(out, 110)}`)
    return out
  }
  statusMap.budget = bSection.ok ? (budget.systemAdjusted ? 'fallback' : 'done') : 'fallback'
  summaries.budget = `核算总额约 ${budget.total.toLocaleString('zh-CN')} 元（${budget.withinBudget ? '在预算内' : '超出预算'}${budget.systemAdjusted ? '，系统已校准' : ''}）`
  emit('agents', bSection.ok
    ? (budget.systemAdjusted ? '预算控制师已完成核算，系统已按预算上限校准弹性项目' : '预算控制师已完成核算')
    : '预算控制师暂时不可用，已由系统按专项估算兜底核算', statusMap)

  // 总指挥整合
  emit('synthesis', '总指挥正在整合各专项成果、生成最终方案…', statusMap)
  let body = ''
  try {
    const res = await chat({ messages: synthesisMessages(ctx, 'plan', sections, budget), maxTokens: 3800, temperature: 0.3 })
    body = stripH1(res.content)
    summaries.lead = '已整合专项成果与预算复核，生成最终方案'
  } catch (e) {
    body = assemblePlan(ctx, sections, budget)
    summaries.lead = `整合模型不可用，已按专项成果模板汇总（${clip(llmErrorInfo(e).message, 40)}）`
    statusMap.lead = 'fallback'
  }
  statusMap.lead = statusMap.lead === 'fallback' ? 'fallback' : 'done'

  const warnings = liveWarnings(live, { mode: 'plan', topic: 'general', destination: ctx.destination })
  const failed = sections.filter((s) => !s.ok).map((s) => AGENT_MAP[s.id].name)
  if (failed.length) warnings.push(`${failed.join('、')}本次未能完成，对应章节已降级为占位说明；其余专项与预算仍可用。`)
  if (bSection && !bSection.ok) warnings.push('预算控制师本次未能完成，预算表由系统按各专项估算兜底核算，建议出发前重新核算。')
  if (adjusted) warnings.push(`预算控制师原始明细合计约 ${adjusted.before} 元，超出预算；系统已对住宿、餐饮、活动、交通等弹性项目按预算上限校准至约 ${adjusted.after} 元（必要时将备用金/购物压至 0，明细中已标注原估算），建议出发前按实际价格复核。`)
  if (!budget.withinBudget) warnings.push(`预算核算总额约 ${budget.total} 元，超出总预算 ${budget.budget} 元（约 ${budget.total - budget.budget} 元）；请参考预算结论中的压缩建议。`)
  if (budget.total === 0) warnings.push('各专项未能给出有效费用估算，预算表为 0，不代表免费；请以实际预订价格为准。')
  // 各专项（尤其线路/景点）可能基于自身粗估给出“总价略超预算”的提示；最终预算以系统核算为准，
  // 当系统核算在预算内时，丢弃这类与最终结论冲突的提示，避免同一回答里既说“在预算内”又说“略超”。
  const overBudgetHint = /(总估算|总费用|总额|合计|总价|预算).{0,18}(略超|超出|超过|超).{0,10}(预算|万元|元)|(略超|超出|超过).{0,8}预算/
  for (const s of sections) for (const c0 of s.caveats || []) {
    const c = cleanBudgetText(c0, `caveat:${s.id}`)
    if (budget.withinBudget && overBudgetHint.test(c)) continue
    if (warnings.length < 8) warnings.push(`${AGENT_MAP[s.id].name}提示：${c}`)
  }
  if (budget.note && /无法|缺口|至少需要|超出/.test(budget.note) && budget.withinBudget) warnings.push('预算结论中提到了缺口/取舍，请仔细阅读预算说明。')
  // 答案正文里的「关键假设」常由综合模型自行撰写，出答案前同样做一次确定性口径清理，保证正文/warnings/明细三者一致。
  body = cleanBudgetText(body, 'answer-body')
  const dedup = [...new Set(warnings.map((w) => cleanBudgetText(w, 'warning')))]

  const answer = cleanBudgetText([
    `# 美国旅行团专家团 · ${ctx.destination} ${ctx.days} 天 ${ctx.people} 人旅行方案`,
    body,
    budgetTable(budget),
    sourcesSection(live, dedup),
  ].filter(Boolean).join('\n\n'), budget)

  return {
    answer, mode: 'plan', sources: live.sources, warnings: dedup, budget,
    meta: {
      retrievedAt: live.retrievedAt, online: live.online, liveSummary: live.summary, assumptions: ctx.assumptions,
      elapsedMs: Date.now() - t0,
    },
    trace: buildTrace(statusMap, summaries, durations),
  }
}

async function handleEmergency(ctx, live, emit) {
  const isTranslation = ctx.intent === 'translation'
  const needFood = isTranslation || /点菜|点餐|菜单|餐厅|吃|菜|过敏|素食|辣|小费|买单/.test(ctx.message || '')
  const statusMap = { lead: 'working' }
  const durations = {}
  const summaries = {}
  ctx.evidence = evidenceText(live)
  ctx.topic = isTranslation ? 'food' : 'risk'
  const active = ['risk', 'language']
  if (isTranslation) active.unshift('food') // food + risk → language
  if (!isTranslation && needFood) active.push('food')
  active.forEach((id) => { statusMap[id] = 'working' })
  emit('agents', isTranslation ? '总指挥已分派餐饮识别、风险提醒与语言顾问，正在协同处理…' : '总指挥已分派风险应急与语言沟通顾问，正在并行处理…', statusMap)

  const sections = []
  let foodSection = null
  let riskSection = null
  let langSection = null
  const t0 = Date.now()

  if (isTranslation) {
    // 先由餐饮顾问确认英文菜名，风险顾问给简短提醒；语言顾问据此组织发音
    const foodExtra = '这是点餐/表达类求助：请只做「菜品/食品识别」——给出标准英文菜单名（1–2 种常见写法，不确定时说明可能不同）、主要原料/口味/常见过敏原、菜单上可能出现的英文关键词。不要写发音，不要给完整行程或餐厅推荐。'
    const riskExtra = '这是点餐/表达类求助，不是安全事件。只给 2–3 条与本场景直接相关的提醒（过敏/忌口、支付/小费、听不懂时如何求助），以及必要紧急电话；不要展开通用安全清单。'
    const [food, risk] = await Promise.all([runSpecialist('food', ctx, live, foodExtra, 1800), runSpecialist('risk', ctx, live, riskExtra, 1100)])
    foodSection = food; riskSection = risk
    for (const s of [food, risk]) {
      durations[s.id] = s.durationMs
      statusMap[s.id] = s.ok ? 'done' : 'fallback'
      summaries[s.id] = s.ok ? firstLineSummary(s.markdown) : `降级：${clip(s.error || '调用失败', 40)}`
      sections.push(s)
    }
    emit('agents', `餐饮识别与风险提醒已完成，语言顾问正在组织英文表达与发音…`, statusMap)
    const langExtra = `【餐饮顾问：菜品识别】\n${food.ok ? food.markdown : '（餐饮顾问本次未能完成，请按常识判断菜品英文名，并在不确定时明确说明）'}\n\n【风险顾问：场景提醒】\n${risk.ok ? risk.markdown : '（风险顾问本次未能完成；请至少提醒：过敏/忌口要明确告知店员，紧急情况拨打 911）'}\n\n请给出点餐场景下可直接说出的英文、近似谐音、慢速分块与替代表达；菜名以餐饮顾问给出的英文名为准，不确定的音标不要编。`
    langSection = await runSpecialist('language', ctx, live, langExtra, 2600)
    durations.language = langSection.durationMs
    statusMap.language = langSection.ok ? 'done' : 'fallback'
    summaries.language = langSection.ok ? firstLineSummary(langSection.markdown) : `降级：${clip(langSection.error || '调用失败', 40)}`
    sections.push(langSection)
    emit('agents', langSection.ok ? '语言顾问已给出可读出的英文表达' : '语言顾问暂时不可用，已保留其他专项结果', statusMap)
  } else {
    const isRobbery = /抢|偷|盗|劫|飞车党|扒手/.test(ctx.message || '')
    const riskExtra = '这是现场安全/求助类突发情况：请按紧急程度给出最优先的 3–5 个行动步骤、需要立即拨打的电话（美国报警/急救 911；中国外交部全球领事保护与服务应急热线 +86-10-12308；当地使领馆电话仅在实时来源支持时写出，否则提示查询官网）、需要保留的证据与后续。语气冷静，句子短、可执行。'
      + (isRobbery ? ' 若涉及被抢/被盗：先确保人身安全，不要追赶或反抗；立即拨打 911（可要求中文翻译）；尽快报警并索取报案号/回执（保险理赔与补办证件都要用）；挂失银行卡、冻结移动支付、远程锁定手机；护照被抢联系使领馆补办旅行证；保留证据和物品清单。' : '')
    const langExtra = '这是现场安全/求助场景（不是点菜）。请给 3–5 句现在就能说出口的英文短句：说明情况、请求帮助、请求报警/叫救护车、请求中文翻译或翻译 App；每句带国际音标（不确定时省略并说明）与中文近似谐音（注明近似）、慢速分块、中文意思。优先短句，不要长篇语法。'
    const tasks = [
      runSpecialist('risk', ctx, live, riskExtra, 1500).then((s) => ({ s, id: 'risk' })),
      runSpecialist('language', ctx, live, langExtra, 2600).then((s) => ({ s, id: 'language' })),
    ]
    if (needFood) tasks.push(runSpecialist('food', ctx, live, '这是食物过敏/餐饮相关的突发场景：请识别涉及的食品/菜品的英文名、过敏原与必须告知店员的关键信息；简短，不要写发音。', 1800).then((s) => ({ s, id: 'food' })))
    const done = await Promise.all(tasks)
    for (const { s } of done) {
      durations[s.id] = s.durationMs
      statusMap[s.id] = s.ok ? 'done' : 'fallback'
      summaries[s.id] = s.ok ? firstLineSummary(s.markdown) : `降级：${clip(s.error || '调用失败', 40)}`
      if (s.id === 'risk') riskSection = s
      if (s.id === 'language') langSection = s
      if (s.id === 'food') foodSection = s
      sections.push(s)
    }
    emit('agents', '风险与语言专项已完成，总指挥正在整合…', statusMap)
  }

  const okCount = sections.filter((s) => s.ok).length
  if (okCount === 0) {
    throw new TeamError('应急专项 Agent 均未能完成，请检查模型与网络后重试。', 'LLM_FAILED', 502, '紧急情况请直接拨打 911 或联系现场工作人员。')
  }

  emit('synthesis', '总指挥正在把专项结果整理成现在就能用的答复…', statusMap)
  let body = ''
  try {
    const res = await chat({ messages: synthesisMessages(ctx, 'emergency', sections, null), maxTokens: 2400, temperature: 0.25 })
    body = stripH1(res.content)
    summaries.lead = '已整合语言、风险与餐饮专项，生成可立即执行的应急答复'
  } catch (e) {
    body = assembleEmergency(ctx, sections)
    summaries.lead = '整合模型不可用，已按专项成果模板汇总'
    statusMap.lead = 'fallback'
  }
  if (statusMap.lead !== 'fallback') statusMap.lead = 'done'
  // 安全类兜底：即使整合模型漏写，正文也必须给出 911 与 12308（不能只靠页脚提示）。
  if (!isTranslation) {
    if (!/911/.test(body)) body = `**如果仍处于危险中：立即拨打 911（可要求中文接线/翻译）。**\n\n${body}`
    if (!/12308/.test(body)) body = `${body}\n\n**领事保护：+86-10-12308（24 小时）**；也可拨打 +86-10-65612308。`
  }

  const warnings = liveWarnings(live, { mode: 'emergency', topic: ctx.topic, destination: ctx.destination })
  const failed = sections.filter((s) => !s.ok).map((s) => AGENT_MAP[s.id].name)
  if (failed.length) warnings.push(`${failed.join('、')}本次未能完成，对应内容暂缺；紧急情况下请以现场工作人员、911 与官方领事保护渠道为准。`)
  if (isTranslation) warnings.push('英文表达与近似谐音仅供参考；不同餐厅的菜单写法与店员读法可能不同，最终以现场菜单/店员确认为准。')
  if (!isTranslation) warnings.push('现场情况千变万化：如有人身危险，请优先拨打 911 并听从现场执法人员/医护人员指挥。')
  const dedup = [...new Set(warnings)]

  const title = isTranslation ? '应急协助 · 点餐与表达' : '应急协助 · 旅途突发情况'
  const answer = [`# ${title}`, body, sourcesSection(live, dedup)].filter(Boolean).join('\n\n')
  return {
    answer, mode: 'emergency', sources: live.sources, warnings: dedup,
    meta: { retrievedAt: live.retrievedAt, online: live.online, liveSummary: live.summary, assumptions: ctx.assumptions, elapsedMs: Date.now() - t0 },
    trace: buildTrace(statusMap, summaries, durations),
  }
}

function fxAnswer(live) {
  const fx = live.fx
  if (!fx?.ok) {
    const reason = fx?.error || '未知原因'
    return {
      answer: `# 实时咨询 · 美元兑人民币汇率\n\n**本次未能获取实时汇率**（${clip(reason, 120)}），因此无法给出当前数值，也不会用旧汇率代替。\n\n- 请稍后重试，或查看银行 App / 官网的实时牌价。\n- 如果需要换汇，银行现钞卖出价通常高于中间价，实际以成交时为准。`,
      warnings: [`未能获取实时汇率：${clip(reason, 120)}；未给出任何历史/估算汇率。`],
      trace: buildTrace({ lead: 'done', budget: 'fallback' }, { lead: '实时汇率获取失败，已向用户如实说明', budget: '降级：实时汇率源不可用' }, {}),
    }
  }
  const msg = live.__message || ''
  let amt = null
  let m = msg.match(/(\d+(?:\.\d+)?)\s*(万)?\s*(?:美元|美金|USD|\$)/i) || msg.match(/(?:美元|美金|USD|\$)\s*(\d+(?:\.\d+)?)\s*(万)?/i)
  if (m) { amt = Number(m[1]) * (m[2] ? 10000 : 1); if (!Number.isFinite(amt)) amt = null }
  const converted = amt !== null ? (amt * fx.rate) : null
  const lines = [`# 实时咨询 · 美元兑人民币汇率`, '']
  lines.push(`**结论：按 ${fx.date || '最新可得'} 的参考汇率，1 美元 ≈ ${fx.rate} 元人民币。**`, '')
  lines.push(`- 汇率日期：**${fx.date || '未标注'}**（${fx.provider}）；检索时间：**${localTimeText(fx.retrievedAt)}**（北京时间）。`)
  if (converted !== null) lines.push(`- 换算：**${amt.toLocaleString('zh-CN')} 美元 ≈ ${converted.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 元人民币**（按中间参考价粗算）。`)
  lines.push(`- 这是欧洲央行参考汇率，不是银行现钞买卖价；银行/信用卡/支付宝等实际换汇价会略有差异，以成交时为准。`)
  lines.push(`- 汇率随时波动，换汇当天请再查一次；需要我按这个汇率重算你的旅行预算，直接告诉我金额即可。`)
  return {
    answer: lines.join('\n'),
    warnings: [],
    trace: buildTrace({ lead: 'done', budget: 'done' }, { lead: '识别为汇率咨询，调取实时汇率并换算', budget: '读取 Frankfurter/ECB 参考汇率并完成换算（规则计算）' }, {}),
  }
}

function weatherAnswer(live, destination) {
  const w = live.weather
  if (!w?.ok) {
    const reason = w?.error || '未知原因'
    return {
      answer: `# 实时咨询 · 天气\n\n**本次未能获取「${destination || '目的地'}」的实时天气预报**（${clip(reason, 140)}）。\n\n- 没有实时数据时，我不会用常年平均或旧预报来代替当前天气。\n- 请稍后重试，或查看美国国家气象局 weather.gov / 当地气象 App；出发前 1–3 天再确认一次。`,
      warnings: [`天气获取失败：${clip(reason, 120)}；未给出估算或历史天气。`],
      trace: buildTrace({ lead: 'done', risk: 'fallback' }, { lead: '识别为天气咨询，天气接口失败并如实说明', risk: '降级：Open-Meteo 未返回数据' }, {}),
    }
  }
  const lines = [`# 实时咨询 · ${w.places.map((p) => p.place).join(' / ')} 天气预报`, '']
  for (const p of w.places) {
    lines.push(`### ${p.place}${p.admin1 ? '（' + p.admin1 + '）' : ''}`)
    if (p.current) lines.push(`- 当前：**${p.current.temp}°C，${p.current.text}**（当地时间 ${p.timezone}）`)
    lines.push('', '| 日期 | 天气 | 最低/最高气温 | 降水概率 |', '|---|---|---:|---:|')
    for (const d of p.days) lines.push(`| ${d.date} | ${d.text} | ${d.min}°C / ${d.max}°C | ${d.rain ?? '—'}% |`)
    lines.push('')
  }
  lines.push(`- 数据来源：Open-Meteo 天气预报接口；检索时间：**${localTimeText(live.retrievedAt)}**（北京时间）。`)
  lines.push('- 这是未来 7 天预报；更远日期无法可靠预报，请临近出发再看。美国国家气象局 weather.gov 可查官方预警；山区/国家公园昼夜温差大，注意带外套与防雨。')
  return {
    answer: lines.join('\n'),
    warnings: w.error ? [`部分地区天气未获取：${clip(w.error, 100)}`] : [],
    trace: buildTrace({ lead: 'done', risk: 'done' }, { lead: '识别为天气咨询，读取实时预报并汇总', risk: '读取 Open-Meteo 未来 7 天预报（规则汇总）' }, {}),
  }
}

async function handleInfo(ctx, live, emit) {
  const topic = ctx.topic || 'general'
  const t0 = Date.now()
  const statusMap = { lead: 'working' }
  const durations = {}
  const summaries = {}

  if (topic === 'fx') {
    live.__message = ctx.message
    const r = fxAnswer(live)
    const warnings = [...(r.warnings || [])]
    const liveWarn = liveWarnings(live, { mode: 'info', topic, destination: ctx.destination })
    const dedup = [...new Set([...warnings, ...liveWarn])]
    return {
      answer: `${r.answer}\n\n${sourcesSection(live, dedup)}`.trim(),
      mode: 'info', sources: live.sources, warnings: dedup,
      meta: { retrievedAt: live.retrievedAt, online: live.online, liveSummary: live.summary, assumptions: ctx.assumptions, elapsedMs: Date.now() - t0 },
      trace: r.trace,
    }
  }
  if (topic === 'weather') {
    if (!ctx.destination) {
      return {
        answer: '# 实时咨询 · 天气\n\n请告诉我具体城市或区域（例如「洛杉矶」「旧金山」「纽约」），我马上联网查未来几天的天气预报。',
        mode: 'clarify', sources: [], warnings: [],
        meta: { retrievedAt: live.retrievedAt, online: live.online, liveSummary: live.summary, elapsedMs: Date.now() - t0 },
        trace: buildTrace({ lead: 'done' }, { lead: '天气咨询缺少目的地，已请用户补充' }, {}),
      }
    }
    const r = weatherAnswer(live, ctx.destination)
    const dedup = [...new Set([...(r.warnings || []), ...liveWarnings(live, { mode: 'info', topic, destination: ctx.destination })])]
    return {
      answer: `${r.answer}\n\n${sourcesSection(live, dedup)}`.trim(),
      mode: 'info', sources: live.sources, warnings: dedup,
      meta: { retrievedAt: live.retrievedAt, online: live.online, liveSummary: live.summary, assumptions: ctx.assumptions, elapsedMs: Date.now() - t0 },
      trace: r.trace,
    }
  }

  requireLlm()
  ctx.evidence = evidenceText(live)
  const agentByTopic = { visa: 'visa', attractions: 'attractions', transport: 'transport', food: 'food', risk: 'risk' }
  const agentId = agentByTopic[topic] || null
  let markdown = ''
  let usedAgent = null
  emit('agents', agentId ? `总指挥已将实时咨询转交${AGENT_MAP[agentId].name}…` : '总指挥正在结合实时信息组织答复…', statusMap)
  if (agentId) {
    statusMap[agentId] = 'working'
    emit('agents', `${AGENT_MAP[agentId].name}正在检索并核对实时信息…`, statusMap)
    const started = Date.now()
    try {
      const res = await chat({ messages: infoMessages(ctx, agentId, topic), maxTokens: 1300, temperature: 0.3 })
      markdown = stripH1(res.content)
      durations[agentId] = Date.now() - started
      statusMap[agentId] = 'done'
      summaries[agentId] = firstLineSummary(markdown)
      usedAgent = agentId
      emit('agents', `${AGENT_MAP[agentId].name}已完成`, statusMap)
    } catch (e) {
      durations[agentId] = Date.now() - started
      statusMap[agentId] = 'fallback'
      summaries[agentId] = `降级：${clip(llmErrorInfo(e).message, 40)}`
      emit('agents', `${AGENT_MAP[agentId].name}暂时不可用，由总指挥直接回答`, statusMap)
    }
  }
  if (!markdown) {
    const res = await chat({ messages: infoMessages(ctx, null, topic), maxTokens: 1300, temperature: 0.3 })
    markdown = stripH1(res.content)
  }
  summaries.lead = agentId && usedAgent ? `已协调${AGENT_MAP[agentId].name}并结合实时信息回复` : '已结合实时信息直接回复'
  statusMap.lead = 'done'
  const warnings = liveWarnings(live, { mode: 'info', topic, destination: ctx.destination })
  if (agentId && !usedAgent) warnings.push(`${AGENT_MAP[agentId].name}本次未能完成，答复由总指挥直接生成，建议对关键数字再核实。`)
  const answer = `# 实时咨询 · ${topicLabel(topic)}\n\n${markdown}\n\n${sourcesSection(live, warnings)}`.trim()
  return {
    answer, mode: 'info', sources: live.sources, warnings,
    meta: { retrievedAt: live.retrievedAt, online: live.online, liveSummary: live.summary, assumptions: ctx.assumptions, elapsedMs: Date.now() - t0 },
    trace: buildTrace(statusMap, summaries, durations),
  }
}

function topicLabel(topic) {
  return { fx: '汇率', weather: '天气', visa: '签证与入境', attractions: '景点与预约', transport: '交通与住宿', food: '餐饮', risk: '安全与应急', general: '实时咨询' }[topic] || '实时咨询'
}

function greetingAnswer() {
  return {
    answer: [
      '# 你好，我是「美国旅行团专家团」总指挥',
      '',
      '我背后有 8 位专项 Agent：线路规划、景点与活动、交通与住宿、餐饮推荐、预算控制、签证与行前、风险与应急、语言与应急沟通。可以帮你做三类事：',
      '',
      '- **常规旅行规划**：填写目的地、出行人数、总预算，我会拆解任务、并行派发专项 Agent、复核预算并整合成逐日方案（含费用明细、来源与时效）。',
      '- **实时咨询**：汇率、天气、签证/ESTA、门票预约、交通与安全提醒——我先联网检索，再以最新来源回答，并标注检索时间。',
      '- **旅途应急**：点菜不会说、过敏/忌口、护照被偷、生病就医、航班取消等——先给现在就能说的话和步骤，再给求助电话与后续。',
      '',
      '直接在上方大输入框描述情况即可；也可以点下面的例子快速开始。',
    ].join('\n'),
    mode: 'info', warnings: [], sources: [],
    trace: buildTrace({ lead: 'done' }, { lead: '能力介绍，未进行联网检索，也未调用专项 Agent' }, {}),
  }
}

// ---------- 入口 ----------
/**
 * @param {{message?:string, destination?:string, people?:number|string, budget?:number|string}} raw
 * @param {{onStatus?: (e:any)=>void}} [hooks]
 */
export async function runTeam(raw = {}, hooks = {}) {
  const startedAt = Date.now()
  const cfg = getConfig()
  const emit = makeEmitter(hooks)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TeamError('请求体必须是 JSON 对象', 'INVALID_INPUT', 400)
  const fields = {
    destination: raw.destination ?? '', people: raw.people ?? '', budget: raw.budget ?? '',
  }
  const messageRaw = typeof raw.message === 'string' ? raw.message : ''
  const message = messageRaw.trim()
  if (message.length > cfg.maxMessageChars) throw new TeamError(`输入内容过长（${message.length} 字），请控制在 ${cfg.maxMessageChars} 字以内。`, 'INVALID_INPUT', 400)
  if (!message && !String(fields.destination).trim() && !String(fields.people).trim() && !String(fields.budget).trim()) {
    throw new TeamError('请至少输入目的地、出行人数、预算，或描述你的旅行问题。', 'INVALID_INPUT', 400, '例如：帮我规划加州 10 天行程，2 人，总预算 3 万元。')
  }
  // 仅填表单时，合成一句自然语言作为消息
  let workMessage = message
  if (!workMessage) {
    const bits = []
    if (String(fields.destination).trim()) bits.push(String(fields.destination).trim())
    if (String(fields.people).trim()) bits.push(`${String(fields.people).trim()} 人`)
    if (String(fields.budget).trim()) bits.push(`预算 ${String(fields.budget).trim()} 元`)
    workMessage = `请帮我规划一次旅行：${bits.join('，')}。`
  }

  // 解析
  const destination = extractDestination(workMessage, fields)
  const peopleRes = extractPeople(workMessage, fields)
  const budgetRes = extractBudget(workMessage, fields)
  let days = extractDays(workMessage)
  const startDateText = extractStartDate(workMessage)
  let daysAssumed = false
  const assumptions = []
  const issues = []
  if (peopleRes.issue) issues.push(peopleRes.issue)
  if (budgetRes.issue) issues.push(budgetRes.issue)

  const greeting = !fields.destination && !fields.people && !fields.budget && /^(你好|您好|hi|hello|嗨|在吗|你是谁|你能做什么|怎么用|帮助|help)[!！。.\s]*$/i.test(message)
  if (greeting) {
    const g = greetingAnswer()
    return makeResult({ ...g, meta: { elapsedMs: Date.now() - startedAt, assumptions: ['未进行联网检索'] } })
  }

  // 明显超出范围的目的地（非美国）
  let current = { mode: 'info', topic: 'general', intent: 'info' }
  const provisionalMode = detectIntent(workMessage, { destination, people: peopleRes.value, budgetCny: budgetRes.raw?.amount || null })
  if (destination && !US_RE.test(destination) && provisionalMode.mode !== 'emergency') {
    const answer = [
      '# 服务范围说明',
      '',
      `本专家团专注于**美国**旅行规划与在美突发情况，暂不覆盖「${destination}」的行程设计。`,
      '',
      `如果你要去的是美国，请把目的地改成具体城市或区域（例如「洛杉矶」「纽约」「加州 10 天」），我会立即让 8 位专项 Agent 协同开工。`,
    ].join('\n')
    return makeResult({
      answer, mode: 'info', warnings: [], trace: buildTrace({ lead: 'done' }, { lead: '识别到非美国目的地，如实说明服务范围' }, {}),
      meta: { elapsedMs: Date.now() - startedAt, assumptions: ['本次未进行联网检索'] },
    })
  }

  let intent = detectIntent(workMessage, { destination, people: peopleRes.value, budgetCny: budgetRes.raw?.currency === 'CNY' ? budgetRes.raw.amount : null })
  current = intent

  // 常规规划：校验必填项（缺信息时无需模型与联网，直接请用户补充）
  if (intent.mode === 'plan') {
    const missing = []
    if (!destination) missing.push('destination')
    if (!peopleRes.value) missing.push('people')
    if (!budgetRes.raw) missing.push('budget')
    if (missing.length || issues.length) {
      const c = await buildClarify({}, null, missing, issues)
      return makeResult({ ...c, meta: { elapsedMs: Date.now() - startedAt, assumptions: ['尚未开始联网检索与专项规划'] } })
    }
    requireLlm()
    if (!days) { days = defaultDays(destination); daysAssumed = true }
    let daysNote = ''
    if (days > 30) { daysNote = `用户提到 ${days} 天，单次方案按 30 天框架规划`; days = 30; daysAssumed = true }
    if (days < 1) days = 1
    if (daysAssumed) assumptions.push(daysNote || `用户未说明天数，按 ${days} 天常规行程规划，可在补充后天调整`)
    if (/美国$/.test(destination) || destination === '美国') assumptions.push('目的地较宽泛，按全美经典线路规划；补充具体城市后可细化到街区与酒店区域')
  }

  const mode = intent.mode
  // 预检模型配置：在发出任何流式状态之前抛出，服务端可返回正确的 HTTP 503
  if (mode === 'emergency' || (mode === 'info' && !['fx', 'weather'].includes(intent.topic || 'general'))) requireLlm()
  const topic = intent.topic || 'general'
  const isTranslationEmergency = mode === 'emergency' && ['food', 'translation'].includes(topic)
  emit('intake', '总指挥正在理解需求、识别场景并拆解任务…', { lead: 'working' })
  if (isTranslationEmergency) {
    emit('research', '总指挥正在分派餐饮与语言专项 Agent（本题不联网检索，按通用表达与常识作答）…', { lead: 'working' })
  } else {
    emit('research', mode === 'plan'
      ? '总指挥正在联网检索：目的地攻略、签证/ESTA、安全提醒、天气与汇率…'
      : mode === 'emergency'
        ? '总指挥正在联网检索：求助电话、表达方式与最新提醒…'
        : '总指挥正在联网检索最新信息…', { lead: 'working' })
  }

  let live
  try {
    live = await researchLive({
      message: workMessage, destination, mode, topic,
      wantWeather: mode === 'plan' || (mode === 'info' && ['weather', 'risk'].includes(topic)),
      wantFx: mode === 'plan' || (mode === 'info' && topic === 'fx'),
    })
  } catch (e) {
    // 研究阶段不应整体抛错；构造空信息包，让流程明确降级
    live = { online: false, sources: [], weather: { ok: false, places: [], error: e?.message || String(e) }, fx: { ok: false, error: e?.message || String(e) }, failures: [e?.message || String(e)], retrievedAt: nowIso(), searchEngine: 'Bing RSS', topic, summary: '联网检索失败' }
  }

  const ctx = {
    message: workMessage, destination, people: peopleRes.value || null, budgetCny: null, budgetNote: '',
    days, daysAssumed, startDateText, topic, intent: intent.intent, location: destination,
    evidence: '', assumptions,
  }

  if (mode === 'plan') {
    // 预算换算
    const rawB = budgetRes.raw
    if (rawB.currency === 'USD') {
      if (!live.fx?.ok) {
        const c = await buildClarify({}, live, [], [`本次未能获取实时汇率（${clip(live.fx?.error || '未知原因', 80)}），无法把美元预算换算成人民币。请改用人民币填写总预算，或稍后重试。`])
        return makeResult({ ...c, meta: { retrievedAt: live.retrievedAt, online: live.online, liveSummary: live.summary, elapsedMs: Date.now() - startedAt, assumptions: ['未进行规划'] } })
      }
      ctx.budgetCny = Math.round(rawB.amount * live.fx.rate)
      ctx.budgetNote = `按 ${live.fx.date || '检索日'} 参考汇率 1 USD≈${live.fx.rate} CNY 由 ${rawB.amount} 美元换算`
      assumptions.push(ctx.budgetNote)
    } else {
      ctx.budgetCny = rawB.amount
      if (rawB.perPerson) {
        const total = rawB.amount * (peopleRes.value || 1)
        ctx.budgetCny = total
        ctx.budgetNote = `按人均 ${rawB.amount} 元 × ${peopleRes.value} 人换算为全团总预算`
        assumptions.push(ctx.budgetNote)
      }
    }
    assumptions.push('费用为估算，按人民币全团合计；实际以预订时价格为准')
    assumptions.push('实时信息以本次检索时点为准；签证/ESTA、门票预约与天气请出发前再次核实')
    if (ctx.daysAssumed) { /* already added */ }
    const r = await handlePlan(ctx, live, emit)
    return makeResult({ ...r, meta: { ...r.meta, elapsedMs: Date.now() - startedAt, assumptions } })
  }

  if (mode === 'emergency') {
    assumptions.push('应急建议以现场安全为先；英文表达与谐音为辅助，紧急情况请直接拨打 911 并求助现场人员')
    const r = await handleEmergency(ctx, live, emit)
    return makeResult({ ...r, meta: { ...r.meta, elapsedMs: Date.now() - startedAt, assumptions } })
  }

  // info
  if (mode === 'info' && topic !== 'fx' && topic !== 'weather') requireLlm()
  const r = await handleInfo(ctx, live, emit)
  return makeResult({ ...r, meta: { ...r.meta, elapsedMs: Date.now() - startedAt, assumptions } })
}
