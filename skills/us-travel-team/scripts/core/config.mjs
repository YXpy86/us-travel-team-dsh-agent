// 配置加载：环境变量 > 项目 .env > 当前目录 .env > 本机 DSH 凭据（可选回退）
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

// ROOT：项目根目录（core/ 的上一级）；当 core 被复制进 skill 的 scripts/core/ 时，PACKAGE_ROOT 为 skill 根目录。
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const PACKAGE_ROOT = path.basename(ROOT) === 'scripts' ? path.resolve(ROOT, '..') : ROOT
export const VERSION = '1.0.0'
export const APP_NAME = '美国旅行团专家团'

function parseEnvFile(file) {
  const out = {}
  if (!fs.existsSync(file)) return out
  const text = fs.readFileSync(file, 'utf8')
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!m) continue
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    out[m[1]] = v
  }
  return out
}

let cachedEnv = null
function loadEnv() {
  if (cachedEnv) return cachedEnv
  const merged = {}
  // 优先级从低到高：DSH 凭据 < 项目/技能包 .env < 当前目录 .env < 真实环境变量
  const creds = readDshCredential()
  if (creds) merged.DEEPSEEK_API_KEY = creds
  if (PACKAGE_ROOT !== ROOT) Object.assign(merged, parseEnvFile(path.join(ROOT, '.env')))
  Object.assign(merged, parseEnvFile(path.join(PACKAGE_ROOT, '.env')))
  if (path.resolve(process.cwd()) !== path.resolve(PACKAGE_ROOT)) Object.assign(merged, parseEnvFile(path.join(process.cwd(), '.env')))
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && v !== '') merged[k] = v
  }
  cachedEnv = merged
  return merged
}

// 从 DSH 本机凭据读取 refs.DEEPSEEK_API_KEY（仅用于本机直接运行；发布部署请使用环境变量）
function readDshCredential() {
  try {
    if (process.env.ALLOW_DSH_CREDENTIALS === '0') return null
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    const file = path.join(home, '.credentials.yaml')
    if (!fs.existsSync(file)) return null
    const text = fs.readFileSync(file, 'utf8')
    const m = text.match(/^refs:\s*\n(?:[ \t]+[^\n]*\n)*?[ \t]+DEEPSEEK_API_KEY:\s*(\S+)/m)
    return m && /^sk-/.test(m[1]) ? m[1] : null
  } catch {
    return null
  }
}

function intEnv(env, key, fallback, min, max) {
  const n = Number.parseInt(env[key] ?? '', 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function getConfig() {
  const env = loadEnv()
  return {
    appName: APP_NAME,
    version: VERSION,
    deepseekApiKey: env.DEEPSEEK_API_KEY || '',
    deepseekBaseUrl: (env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, ''),
    deepseekModel: env.DEEPSEEK_MODEL || 'deepseek-chat',
    host: env.HOST || '127.0.0.1',
    port: intEnv(env, 'PORT', 8787, 1, 65535),
    llmTimeoutMs: intEnv(env, 'LLM_TIMEOUT_MS', 75000, 5000, 180000),
    searchTimeoutMs: intEnv(env, 'SEARCH_TIMEOUT_MS', 20000, 3000, 60000),
    maxMessageChars: intEnv(env, 'MAX_MESSAGE_CHARS', 4000, 100, 20000),
    rateLimitPerMinute: intEnv(env, 'RATE_LIMIT_PER_MINUTE', 20, 1, 600),
    allowCredentialsFallback: env.ALLOW_DSH_CREDENTIALS !== '0',
  }
}

export function isLlmConfigured() {
  return Boolean(getConfig().deepseekApiKey)
}
