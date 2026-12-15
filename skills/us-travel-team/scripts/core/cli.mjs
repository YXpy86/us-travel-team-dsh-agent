// 命令行入口：与 Web 应用共用同一套 runTeam/实时检索/输出契约。
// 用法：node scripts/travel-team.mjs --plan --destination 加州 --people 2 --budget 30000
import { getConfig, isLlmConfigured, VERSION, APP_NAME } from './config.mjs'
import { runTeam, TeamError } from './orchestrator.mjs'
import { llmErrorInfo, LlmError } from './llm.mjs'
import { classifyTopic } from './search.mjs'

const HELP = `「${APP_NAME}」命令行 v${VERSION}

用法（与 Web 应用共用同一引擎，输出同样的方案/来源/时效/协同轨迹）：
  node scripts/travel-team.mjs --plan --destination <目的地> --people <人数> --budget <人民币总预算> [--days N] [--message "补充要求"]
  node scripts/travel-team.mjs --emergency "我在洛杉矶餐厅，想点麻婆豆腐但不会说英文"
  node scripts/travel-team.mjs --ask "洛杉矶这周末天气怎么样？"
  node scripts/travel-team.mjs --ask "今天美元兑人民币汇率是多少？"
  node scripts/travel-team.mjs --selftest [--online]

参数：
  --plan                 常规旅行规划（缺少目的地/人数/预算时返回追问）
  --emergency, -e        旅途应急（点菜表达、看病、丢护照、航班取消等）
  --ask, -a              实时咨询 / 自由提问（默认模式；不加模式参数时也可直接传 --message）
  --destination, -d      目的地（城市或区域，如 加州、洛杉矶、纽约）
  --people, -p           出行人数（1–30）
  --budget, -b           全团总预算，人民币；可写 30000、3万，美元写 "5000 USD"
  --days                 行程天数（未写时由总指挥按目的地给默认天数并注明假设）
  --message, -m          自然语言补充；应急/咨询场景必填
  --json                 仅向 stdout 输出一个 JSON（{ok:true,result} 或 {ok:false,error}），适合脚本/Agent 集成
  --quiet, -q            不向 stderr 输出进度
  --verbose              文本输出末尾追加模式/在线状态/模型/耗时
  --selftest             离线自检（不调用模型；加 --online 额外检查汇率/天气联网）
  --help, -h             显示本帮助
  --version, -v          显示版本

示例：
  node scripts/travel-team.mjs --plan -d "加州" -p 2 -b 30000 --days 7 -m "想轻松一点，含优胜美地"
  node scripts/travel-team.mjs -e "同伴发烧了，附近哪里看急诊？" --json > answer.json
  node scripts/travel-team.mjs --ask "现在去美国需要 EVUS 吗？费用多少？"

环境变量（可写入项目根目录 .env，见 .env.example）：
  DEEPSEEK_API_KEY       必填（规划/应急/政策类咨询需要；纯汇率/天气不需要）
  DEEPSEEK_MODEL         默认 deepseek-chat
  DEEPSEEK_BASE_URL      默认 https://api.deepseek.com
  LLM_TIMEOUT_MS         默认 75000
  SEARCH_TIMEOUT_MS      默认 20000
  MAX_MESSAGE_CHARS      默认 4000
  ALLOW_DSH_CREDENTIALS  设为 0 可禁用本机 DSH 凭据回退

退出码：0 成功；1 运行/校验失败；2 用法错误。
安全提示：方案与应急建议仅供参考；紧急情况请先拨打 911，并联系中国领事保护热线 +86-10-12308。`

function parseArgs(argv) {
  const opt = { mode: '', _: [] }
  const need = (i, name) => {
    const v = argv[i + 1]
    if (v === undefined || v.startsWith('--')) throw new UsageError(`参数 ${name} 缺少取值。`)
    return v
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    switch (a) {
      case '--help': case '-h': opt.help = true; break
      case '--version': case '-v': opt.version = true; break
      case '--plan': opt.mode = 'plan'; break
      case '--emergency': case '-e': opt.mode = 'emergency'; break
      case '--ask': case '-a': opt.mode = 'info'; break
      case '--destination': case '-d': opt.destination = need(i, a); i++; break
      case '--people': case '-p': opt.people = need(i, a); i++; break
      case '--budget': case '-b': opt.budget = need(i, a); i++; break
      case '--days': opt.days = need(i, a); i++; break
      case '--message': case '-m': opt.message = need(i, a); i++; break
      case '--json': opt.json = true; break
      case '--verbose': opt.verbose = true; break
      case '--quiet': case '-q': opt.quiet = true; break
      case '--selftest': opt.selftest = true; break
      case '--online': opt.online = true; break
      default:
        if (a.startsWith('--')) throw new UsageError(`未知参数：${a}。使用 --help 查看用法。`)
        if (!opt.message && opt._.length === 0) opt.message = a
        else opt._.push(a)
    }
  }
  if (opt._.length) {
    if (opt.mode === 'emergency' || opt.mode === 'info' || !opt.message) {
      opt.message = opt._.join(' ')
    } else {
      opt.message = [opt.message, ...opt._].join(' ')
    }
  }
  return opt
}

class UsageError extends Error {}

function errorPayload(e) {
  if (e instanceof TeamError) return { code: e.code || 'INVALID_INPUT', message: e.message, hint: e.hint || '' }
  if (e instanceof LlmError || (e && typeof e.code === 'string' && e.code.startsWith('LLM_'))) return llmErrorInfo(e)
  return { code: 'INTERNAL', message: `运行失败：${e?.message || e}`, hint: '请检查网络、密钥与参数后重试；如持续失败请附上报错信息反馈。' }
}

function validatePlanArgs(opt) {
  if (opt.days !== undefined) {
    const n = Number(opt.days)
    if (!Number.isFinite(n) || n < 1 || n > 60) throw new UsageError('--days 需为 1–60 的整数。')
  }
  if (opt.people !== undefined && opt.people !== '') {
    const n = Number(opt.people)
    if (!Number.isFinite(n) || n < 1) throw new UsageError('--people 需为 1–30 的整数。')
  }
}

function buildRaw(opt) {
  const raw = {}
  if (opt.destination !== undefined) raw.destination = opt.destination
  if (opt.people !== undefined) raw.people = opt.people
  if (opt.budget !== undefined) raw.budget = opt.budget
  let message = opt.message || ''
  if (opt.mode === 'plan') {
    if (!message) {
      const bits = []
      if (opt.destination) bits.push(`${opt.destination}${opt.days ? ` ${opt.days} 天` : ''}`)
      else if (opt.days) bits.push(`${opt.days} 天`)
      let s = bits.length ? `请帮我规划${bits.join('')}旅行` : '请帮我规划一次美国旅行'
      if (opt.people) s += `，${opt.people} 人`
      if (opt.budget) s += `，总预算 ${opt.budget} 元`
      message = s + '。'
    } else if (opt.days && !/天|日|周/.test(message)) {
      message += `，行程 ${opt.days} 天`
    }
  } else if (opt.mode === 'emergency') {
    if (!message) throw new UsageError('--emergency 需要提供具体情况，例如：--emergency "在餐厅想点麻婆豆腐但不会用英文表达"。')
  } else if (opt.mode === 'info') {
    if (!message) throw new UsageError('--ask 需要提供问题，例如：--ask "今天美元兑人民币汇率是多少？"。')
  } else if (!message && !opt.destination && !opt.people && !opt.budget) {
    throw new UsageError('请提供问题或规划信息；使用 --help 查看用法。')
  }
  if (message) raw.message = message
  return raw
}

function printResultText(result, opt) {
  const out = []
  out.push(result.answer || '')
  if (opt.verbose) {
    out.push('', '---', `模式：${result.mode}｜在线：${result.meta?.online ? '是' : '否'}｜模型：${result.meta?.model || '-'}｜耗时：${Math.round((result.meta?.elapsedMs || 0) / 1000)}s`)
    if (result.warnings?.length) out.push(`提示：${result.warnings.join('；')}`)
  }
  process.stdout.write(out.join('\n').trimEnd() + '\n')
}

async function runSelftest(opt) {
  const results = []
  const check = async (name, fn) => {
    try {
      const detail = await fn()
      results.push({ name, ok: true, detail: detail || '' })
      if (!opt.json) console.log(`  [通过] ${name}${detail ? ` — ${detail}` : ''}`)
    } catch (e) {
      results.push({ name, ok: false, detail: e?.message || String(e) })
      if (!opt.json) console.log(`  [失败] ${name} — ${e?.message || e}`)
    }
  }
  if (!opt.json) console.log(`\n「${APP_NAME}」v${VERSION} 自检${opt.online ? '（含联网检查）' : '（离线，不调用模型）'}\n`)
  await check('配置可读取', () => {
    const c = getConfig()
    return `模型 ${c.deepseekModel}，端口 ${c.port}，单条上限 ${c.maxMessageChars} 字`
  })
  await check('空输入被拒绝', async () => {
    try { await runTeam({}) } catch (e) {
      if (e?.code === 'INVALID_INPUT') return '返回 INVALID_INPUT'
      throw e
    }
    throw new Error('预期抛出 INVALID_INPUT，但未抛出')
  })
  await check('问候语由总指挥直接回应（不联网、不调模型）', async () => {
    const r = await runTeam({ message: '你好' })
    if (r.mode !== 'info' || !/总指挥/.test(r.answer)) throw new Error('问候答复异常')
    return '已返回能力介绍'
  })
  await check('缺少预算时先追问（不联网、不调模型）', async () => {
    const r = await runTeam({ message: '帮我规划去美国旅行，2 人' })
    if (r.mode !== 'clarify' || !/预算/.test(r.answer)) throw new Error(`预期澄清，实际 mode=${r.mode}`)
    return '返回补充信息清单'
  })
  await check('非美国目的地被如实拒绝', async () => {
    const r = await runTeam({ message: '去日本东京旅行 5 天，2 人，预算 2 万' })
    if (!/服务范围|暂不覆盖/.test(r.answer)) throw new Error('未返回服务范围说明')
    return '明确说明仅覆盖美国'
  })
  await check('超长输入被拒绝', async () => {
    try {
      await runTeam({ message: 'x'.repeat(getConfig().maxMessageChars + 1) })
    } catch (e) {
      if (e?.code === 'INVALID_INPUT') return '返回 INVALID_INPUT'
      throw e
    }
    throw new Error('预期抛出 INVALID_INPUT，但未抛出')
  })
  await check('主题分类（汇率/天气/签证/交通）', () => {
    const cases = [
      ['今天美元兑人民币汇率是多少？', 'fx'], ['洛杉矶这周末天气怎么样？', 'weather'],
      ['现在去美国需要办 EVUS 吗？', 'visa'], ['旧金山机场到市区怎么走？', 'transport'],
    ]
    for (const [q, want] of cases) {
      const got = classifyTopic(q)
      if (got !== want) throw new Error(`「${q}」期望 ${want}，实际 ${got}`)
    }
    return '4/4 分类正确'
  })
  await check('模型配置状态（不视为失败项）', () => {
    return isLlmConfigured() ? '已配置，可运行规划/应急/政策咨询' : '未配置：规划/应急/政策咨询将返回 LLM_NOT_CONFIGURED；汇率/天气仍可用'
  })
  if (opt.online) {
    await check('联网获取美元兑人民币参考汇率', async () => {
      const r = await runTeam({ message: '今天美元兑人民币汇率是多少？' })
      if (!r.meta?.online || !/USD|美元/.test(r.answer)) throw new Error(`未取得在线汇率（online=${r.meta?.online}）`)
      return `来源 ${r.sources.length} 条，检索于 ${r.meta.retrievedAt}`
    })
    await check('联网获取洛杉矶天气', async () => {
      const r = await runTeam({ message: '洛杉矶这周末天气怎么样？' })
      if (!r.meta?.online || !/°C|气温|天气/.test(r.answer)) throw new Error(`未取得在线天气（online=${r.meta?.online}）`)
      return `来源 ${r.sources.length} 条`
    })
  }
  const failed = results.filter((r) => !r.ok)
  const summary = { ok: failed.length === 0, total: results.length, passed: results.length - failed.length, failed: failed.length, checks: results }
  if (opt.json) process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
  else console.log(`\n自检结果：${summary.passed}/${summary.total} 通过${failed.length ? `，${failed.length} 项失败` : ''}。${failed.length ? '' : '引擎基础能力正常。'}\n`)
  return failed.length ? 1 : 0
}

/**
 * CLI 主函数。
 * @param {string[]} argv
 * @returns {Promise<number>} 退出码
 */
export async function main(argv = process.argv.slice(2)) {
  let opt
  try {
    opt = parseArgs(argv)
  } catch (e) {
    process.stderr.write(`用法错误：${e.message}\n使用 --help 查看用法。\n`)
    return 2
  }
  if (opt.help) { process.stdout.write(HELP + '\n'); return 0 }
  if (opt.version) { process.stdout.write(`${APP_NAME} v${VERSION}\n`); return 0 }
  if (opt.selftest) {
    try { return await runSelftest(opt) } catch (e) {
      if (opt.json) process.stdout.write(JSON.stringify({ ok: false, error: errorPayload(e) }, null, 2) + '\n')
      else process.stderr.write(`自检异常：${errorPayload(e).message}\n`)
      return 1
    }
  }
  let raw
  try {
    validatePlanArgs(opt)
    raw = buildRaw(opt)
  } catch (e) {
    if (opt.json) process.stdout.write(JSON.stringify({ ok: false, error: { code: 'USAGE', message: e.message, hint: '使用 --help 查看用法。' } }, null, 2) + '\n')
    else process.stderr.write(`用法错误：${e.message}\n使用 --help 查看用法。\n`)
    return 2
  }
  const showStatus = !opt.json && !opt.quiet
  if (showStatus && !isLlmConfigured() && (opt.mode === 'plan' || opt.mode === 'emergency')) {
    process.stderr.write('提示：未检测到 DEEPSEEK_API_KEY，规划/应急请求将无法生成；请参考 .env.example 配置。\n')
  }
  try {
    const result = await runTeam(raw, {
      onStatus: showStatus ? (e) => { if (e?.message) process.stderr.write(`  · ${e.message}\n`) } : undefined,
    })
    if (opt.json) process.stdout.write(JSON.stringify({ ok: true, result }, null, 2) + '\n')
    else printResultText(result, opt)
    return 0
  } catch (e) {
    const info = errorPayload(e)
    if (opt.json) process.stdout.write(JSON.stringify({ ok: false, error: { code: info.code, message: info.message, hint: info.hint || '' } }, null, 2) + '\n')
    else {
      process.stderr.write(`\n请求未完成（${info.code}）：${info.message}\n`)
      if (info.hint) process.stderr.write(`建议：${info.hint}\n`)
    }
    return 1
  }
}
