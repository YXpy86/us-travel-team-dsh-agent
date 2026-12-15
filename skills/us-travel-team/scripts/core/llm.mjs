// DeepSeek Chat Completions 客户端（零依赖，Node 18+ 内置 fetch）
import { getConfig } from './config.mjs'

export class LlmError extends Error {
  constructor(message, code = 'LLM_ERROR', status = 0) {
    super(message)
    this.name = 'LlmError'
    this.code = code
    this.status = status
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 调用一次对话补全。
 * @param {{messages: Array<{role:string,content:string}>, maxTokens?: number, temperature?: number, json?: boolean, timeoutMs?: number, signal?: AbortSignal}} opts
 */
export async function chat(opts) {
  const cfg = getConfig()
  if (!cfg.deepseekApiKey) {
    throw new LlmError('未配置 DEEPSEEK_API_KEY，无法调用模型。', 'LLM_NOT_CONFIGURED', 503)
  }
  const {
    messages,
    maxTokens = 1800,
    temperature = 0.35,
    json = false,
    timeoutMs = cfg.llmTimeoutMs,
    signal,
  } = opts || {}
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new LlmError('messages 不能为空', 'LLM_BAD_INPUT', 400)
  }
  const body = {
    model: cfg.deepseekModel,
    messages,
    max_tokens: maxTokens,
    temperature,
    stream: false,
  }
  if (json) body.response_format = { type: 'json_object' }

  let lastErr = null
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const res = await fetch(`${cfg.deepseekBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.deepseekApiKey}`,
        },
        body: JSON.stringify(body),
        signal: combined,
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        let msg = text.slice(0, 300)
        try {
          const j = JSON.parse(text)
          msg = j?.error?.message || msg
        } catch {}
        const err = new LlmError(`模型服务返回 HTTP ${res.status}：${msg || '未知错误'}`, 'LLM_HTTP', res.status)
        if (res.status === 429 || res.status >= 500) {
          lastErr = err
          if (attempt === 0) {
            await sleep(800)
            continue
          }
        }
        throw err
      }
      const data = await res.json()
      const content = data?.choices?.[0]?.message?.content
      if (typeof content !== 'string' || !content.trim()) {
        throw new LlmError('模型返回了空内容', 'LLM_EMPTY', 502)
      }
      return {
        content: content.trim(),
        usage: data.usage || null,
        model: data.model || cfg.deepseekModel,
        finishReason: data?.choices?.[0]?.finish_reason || null,
      }
    } catch (e) {
      if (e instanceof LlmError) {
        if (e.code === 'LLM_HTTP' && (e.status === 429 || e.status >= 500) && attempt === 0) continue
        throw e
      }
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
        const err = new LlmError(`模型请求超时（>${Math.round(timeoutMs / 1000)}s）`, 'LLM_TIMEOUT', 504)
        lastErr = err
        if (attempt === 0) {
          await sleep(500)
          continue
        }
        throw err
      }
      const err = new LlmError(`模型请求失败：${e?.cause?.code || e?.message || e}`, 'LLM_NETWORK', 502)
      lastErr = err
      if (attempt === 0) {
        await sleep(600)
        continue
      }
      throw err
    }
  }
  throw lastErr || new LlmError('模型请求失败', 'LLM_ERROR')
}

/**
 * 容错修复模型输出的 JSON 文本（不改变字符串内容语义）：
 * 1) 把字符串内部的裸换行/制表符等控制字符转义；
 * 2) 去掉对象/数组末尾多余逗号（字符串内部的逗号不动）。
 * 仅处理语法层面的常见瑕疵，不猜测缺失字段。
 */
export function repairJsonText(input) {
  if (typeof input !== 'string') return input
  const s = input.replace(/^\uFEFF/, '')
  let out = ''
  let inStr = false
  let esc = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (esc) { out += ch; esc = false; continue }
      if (ch === '\\') { out += ch; esc = true; continue }
      if (ch === '"') { inStr = false; out += ch; continue }
      if (ch === '\n') { out += '\\n'; continue }
      if (ch === '\r') { out += '\\r'; continue }
      if (ch === '\t') { out += '\\t'; continue }
      if (ch < ' ') { out += ' '; continue }
      out += ch
    } else {
      if (ch === '"') { inStr = true; out += ch; continue }
      if (ch === ',') {
        let j = i + 1
        while (j < s.length && /\s/.test(s[j])) j++
        if (s[j] === '}' || s[j] === ']') continue // 跳过尾逗号
        out += ch
        continue
      }
      out += ch
    }
  }
  return out
}

/** 调用模型并解析 JSON 对象；模型偶尔包 ```json 围栏、前后加解释或带语法小瑕疵时自动提取/修复。 */
export async function chatJSON(opts) {
  const res = await chat({ ...opts, json: true })
  const text = res.content
  const tryParse = (s) => {
    for (const candidate of [s, repairJsonText(s)]) {
      try {
        const v = JSON.parse(candidate)
        if (v && typeof v === 'object' && !Array.isArray(v)) return v
      } catch { /* 尝试下一种候选 */ }
    }
    return null
  }
  const candidates = [text]
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) candidates.push(fence[1].trim())
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1))
  if (start >= 0 && end < 0) candidates.push(text.slice(start)) // 末尾缺少 }
  let parsed = null
  for (const c of candidates) {
    parsed = tryParse(c)
    if (parsed) break
  }
  if (!parsed) {
    const err = new LlmError('模型返回内容不是合法 JSON', 'LLM_BAD_JSON', 502)
    err.finishReason = res.finishReason || null
    err.rawLength = text.length
    err.rawTail = text.slice(-200)
    throw err
  }
  return { data: parsed, usage: res.usage, model: res.model, finishReason: res.finishReason || null }
}

export function llmErrorInfo(e) {
  const code = e?.code || 'LLM_ERROR'
  const map = {
    LLM_NOT_CONFIGURED: '未配置模型密钥。请在项目根目录 .env 中设置 DEEPSEEK_API_KEY 后重启服务。',
    LLM_TIMEOUT: '模型响应超时，请稍后重试。',
    LLM_HTTP: '模型服务暂时不可用，请稍后重试。',
    LLM_NETWORK: '无法连接模型服务，请检查网络或 DEEPSEEK_BASE_URL。',
    LLM_BAD_JSON: '模型输出解析失败，请重试。',
    LLM_EMPTY: '模型返回内容为空，请重试。',
  }
  return { code, message: e?.message || '模型调用失败', hint: map[code] || '请稍后重试。' }
}
