import type {
  AiThinkingMode,
  TranslationBatchFailure,
  TranslationBatchItem,
  TranslationBatchRequest,
  TranslationBatchResult,
  TranslationGlossaryEntry,
  TranslationTokenUsage
} from '../../shared/types'
import { getAiRuntimeConfig } from './ai'
import { getInstance } from './instances'
import { mergeCommunityGlossary } from './translationGlossary'
import { thinkingParams } from './aiThinking'
import { sameProtectedTokens } from './translationText'

const AI_TIMEOUT_MS = 70_000
const MAX_ITEMS = 30
const MAX_ITEM_CHARS = 4000
const MAX_TOTAL_CHARS = 8000
const MAX_GLOSSARY = 200

function stripCodeFence(value: string): string {
  const text = value.trim()
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  return fenced ? fenced[1].trim() : text
}

class RetryableBatchError extends Error {}

function parseItems(raw: string): {
  items: { id: string; text: string }[]
  model: string | null
  usage: TranslationTokenUsage | null
} {
  const parsed = JSON.parse(raw) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[]
    model?: string
    usage?: {
      prompt_tokens?: number
      completion_tokens?: number
      total_tokens?: number
    }
  }
  const choice = parsed.choices?.[0]
  const content = choice?.message?.content ?? ''
  const finish = choice?.finish_reason ?? ''
  if (!content.trim()) {
    throw new RetryableBatchError(
      `模型没有返回正文${finish ? `（finish_reason=${finish}）` : ''}，可能是推理过程占满了输出；请换非推理模型或缩小批次`
    )
  }
  if (finish === 'length') {
    throw new RetryableBatchError('模型输出被截断（finish_reason=length），需要缩小批次重试')
  }
  const cleaned = stripCodeFence(content)
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) {
    throw new RetryableBatchError(
      `AI 没有返回 JSON 翻译结果（输出 ${content.length} 字符${finish ? `，finish_reason=${finish}` : ''}）`
    )
  }
  let data: { items?: unknown }
  try {
    data = JSON.parse(cleaned.slice(start, end + 1)) as { items?: unknown }
  } catch {
    throw new RetryableBatchError('AI 返回的 JSON 不完整或格式错误，需要缩小批次重试')
  }
  if (!Array.isArray(data.items)) throw new RetryableBatchError('AI 返回的翻译结果缺少 items')
  const items: { id: string; text: string }[] = []
  for (const item of data.items) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    if (typeof value.id !== 'string' || typeof value.text !== 'string') continue
    items.push({ id: value.id.slice(0, 160), text: value.text })
  }
  const promptTokens = Number.isFinite(parsed.usage?.prompt_tokens)
    ? Math.max(0, Math.floor(Number(parsed.usage?.prompt_tokens)))
    : 0
  const completionTokens = Number.isFinite(parsed.usage?.completion_tokens)
    ? Math.max(0, Math.floor(Number(parsed.usage?.completion_tokens)))
    : 0
  const declaredTotal = Number.isFinite(parsed.usage?.total_tokens)
    ? Math.max(0, Math.floor(Number(parsed.usage?.total_tokens)))
    : 0
  const totalTokens = declaredTotal || promptTokens + completionTokens
  const usage =
    promptTokens || completionTokens || totalTokens
      ? { promptTokens, completionTokens, totalTokens }
      : null
  return { items, model: parsed.model ?? null, usage }
}

function sanitizeItems(raw: unknown): TranslationBatchItem[] {
  if (!Array.isArray(raw)) throw new Error('请选择需要翻译的条目')
  const seen = new Set<string>()
  const items: TranslationBatchItem[] = []
  let total = 0
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    const id = typeof value.id === 'string' ? value.id.trim().slice(0, 160) : ''
    const text = typeof value.text === 'string' ? value.text.slice(0, MAX_ITEM_CHARS) : ''
    if (!id || !text.trim() || seen.has(id)) continue
    seen.add(id)
    total += text.length
    if (total > MAX_TOTAL_CHARS || items.length >= MAX_ITEMS) break
    items.push({
      id,
      text,
      field: typeof value.field === 'string' ? value.field.slice(0, 160) : undefined,
      kind:
        value.kind === 'json' ||
        value.kind === 'json5' ||
        value.kind === 'snbt' ||
        value.kind === 'lang' ||
        value.kind === 'comment'
          ? value.kind
          : undefined
    })
  }
  if (items.length === 0) throw new Error('没有可翻译的条目')
  return items
}

function sanitizeGlossary(raw: unknown): TranslationGlossaryEntry[] {
  if (!Array.isArray(raw)) return []
  const entries: TranslationGlossaryEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    const source = typeof value.source === 'string' ? value.source.trim().slice(0, 80) : ''
    const target = typeof value.target === 'string' ? value.target.trim().slice(0, 80) : ''
    if (!source || !target) continue
    entries.push({ source, target })
    if (entries.length >= MAX_GLOSSARY) break
  }
  return entries
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function glossaryMisses(
  source: string,
  translated: string,
  glossary: TranslationGlossaryEntry[]
): string[] {
  const misses: string[] = []
  const lowerSource = source.toLowerCase()
  const lowerTranslated = translated.toLowerCase()
  for (const entry of glossary) {
    const term = entry.source.trim()
    const target = entry.target.trim()
    if (term.length < 3 || !target) continue
    const lowerTerm = term.toLowerCase()
    const present = /^[a-z0-9 ._-]+$/i.test(term)
      ? new RegExp(`\\b${escapeRegExp(lowerTerm)}\\b`, 'i').test(lowerSource)
      : lowerSource.includes(lowerTerm)
    if (!present) continue
    if (lowerTranslated.includes(target.toLowerCase())) continue
    misses.push(`术语「${term}」建议译作「${target}」`)
    if (misses.length >= 2) break
  }
  return misses
}

async function postChat(
  endpoint: string,
  key: string | null,
  body: Record<string, unknown>
): Promise<{ response: Response; raw: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { Authorization: `Bearer ${key}` } : {})
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    return { response, raw: await response.text() }
  } catch (error) {
    if (controller.signal.aborted) throw new Error('AI 翻译超时，请检查网络或换一个模型')
    throw new Error(`无法连接 AI 服务：${error instanceof Error ? error.message : '网络错误'}`)
  } finally {
    clearTimeout(timer)
  }
}

async function requestTranslations(
  endpoint: string,
  key: string | null,
  model: string,
  mode: AiThinkingMode,
  system: string,
  payload: string
): Promise<{
  items: { id: string; text: string }[]
  model: string | null
  usage: TranslationTokenUsage | null
  sentBytes: number
}> {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: payload }
    ],
    temperature: 0.2,
    max_tokens: 4096,
    stream: false
  }
  const optional = thinkingParams(model, mode)
  Object.assign(body, optional)
  let { response, raw } = await postChat(endpoint, key, body)
  if (!response.ok && response.status === 400 && Object.keys(optional).length > 0) {
    for (const name of Object.keys(optional)) delete body[name]
    ;({ response, raw } = await postChat(endpoint, key, body))
  }
  if (!response.ok) throw new Error(`AI 服务返回 ${response.status}：${raw.slice(0, 240)}`)
  const parsed = parseItems(raw)
  return {
    items: parsed.items,
    model: parsed.model,
    usage: parsed.usage,
    sentBytes: Buffer.byteLength(payload, 'utf8')
  }
}

export async function translateBatch(
  request: TranslationBatchRequest
): Promise<TranslationBatchResult> {
  const instance = await getInstance(request.instanceId)
  const config = await getAiRuntimeConfig()
  if (!config.enabled) throw new Error('AI 翻译还没有启用，请先到「设置 → AI 辅助」配置')
  if (!config.baseUrl || !config.model) throw new Error('请先填写 AI 服务地址和模型')
  const items = sanitizeItems(request.items)
  const glossary = await mergeCommunityGlossary(
    sanitizeGlossary(request.glossary),
    items.map((item) => item.text)
  )
  const endpoint = /\/chat\/completions$/i.test(config.baseUrl)
    ? config.baseUrl
    : `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const translationModel = config.translationModel || config.model
  const system = `你是 Minecraft Java 版整合包的简体中文本地化编辑，不是逐词翻译器。目标是“信、达、雅”：先准确理解原文，再用中文玩家自然会说、整合包作者会写的方式表达。

核心规则：
1. 以整句/整条为单位理解，不按英文词序硬译。可以调整语序、省略重复主语、拆分或合并从句，但不能增删信息、改变条件或机制。
2. 去翻译腔：少用“进行 / 使得 / 对于……来说 / 在……方面 / 通过……来 / 以便 / 从而 / 有着 / 是……的 / 能够被”；避免滥用“一个、这个、它的”。任务描述里的 “you” 通常直接省略。
3. 按文本类型处理（items 里的 kind/field 只用于判断类型）：
   - 任务标题：2–8 个汉字优先，名词短语为主；不要写成“……的任务”或“进行……”。
   - 任务描述：像中文任务书，短句、自然叙述，保留原文语气和信息；不要保留英文从句骨架。
   - UI / 物品名 / 提示：短，能直接放进按钮或一行提示。
   - 配置注释：简洁，技术词保留，不扩写。
4. 术语：优先使用给出的术语表；Minecraft 社区已有通用译名时用通用译名；没有通用译名的专有名词保留英文，不要硬造新译名。
5. 严格保留：占位符（%s、%1$s、{0}、\${...}）、颜色代码（§a、&a）、换行/制表转义、URL、文件路径、命令、物品/方块/配方 ID、数字、英文缩写（AE2、RF、FE 等）。
6. 不解释、不扩写、不合并条目；每条译文只对应原 id，不要输出额外字段。

只学下面示例的语气，不要照抄内容：
- "Right-click to place" → "右键放置"（不要“右键点击以放置”）
- "This item can be used to store energy" → "可用于储存能量"（不要“这个物品可以被用来储存能量”）
- "A powerful tool that allows you to..." → "一件强大的工具，可以……"（不要“一个强大的工具，它允许你……”）
- "Welcome to the world of Create" → "欢迎来到机械动力的世界"（术语表要求保留时除外）

只返回一个 JSON 对象：{"items":[{"id":"原 id","text":"译文"}]}。不要返回 Markdown、解释或额外字段。`
  const context = {
    instance: instance.name,
    gameVersion: instance.gameVersion,
    loader: instance.loader,
    loaderVersion: instance.loaderVersion
  }
  const warnings: string[] = []
  const accepted = new Map<string, string>()
  const failures = new Map<string, string>()
  let sentBytes = 0
  let model: string | null = null
  const usage: TranslationTokenUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
  let usageReported = false

  const reject = (item: TranslationBatchItem, reason: string): void => {
    failures.set(item.id, reason)
    warnings.push(`${item.field ?? item.id}：${reason}`)
  }

  const run = async (batch: TranslationBatchItem[], secondPass: boolean): Promise<void> => {
    const payload = JSON.stringify({
      context,
      glossary,
      items: batch.map((item) => ({
        id: item.id,
        text: item.text,
        field: item.field ?? null,
        kind: item.kind ?? null
      }))
    })
    let result
    try {
      result = await requestTranslations(
        endpoint,
        config.key,
        translationModel,
        config.translationThinking,
        system,
        payload
      )
    } catch (error) {
      if (batch.length > 1 && error instanceof RetryableBatchError) {
        const mid = Math.ceil(batch.length / 2)
        await run(batch.slice(0, mid), false)
        await run(batch.slice(mid), false)
        return
      }
      throw error
    }
    sentBytes += result.sentBytes
    model = result.model ?? model
    if (result.usage) {
      usage.promptTokens += result.usage.promptTokens
      usage.completionTokens += result.usage.completionTokens
      usage.totalTokens += result.usage.totalTokens
      usageReported = true
    }
    const byId = new Map(result.items.map((item) => [item.id, item.text]))
    for (const item of batch) {
      const raw = byId.get(item.id)
      if (typeof raw !== 'string' || !raw.trim()) {
        reject(item, '模型没有返回这一条译文')
        continue
      }
      const text = raw.trim()
      if (!/[\u3400-\u9fff]/.test(text)) {
        reject(item, '译文没有中文')
        continue
      }
      if (!sameProtectedTokens(item.text, text)) {
        reject(item, '占位符或 ID 被改动')
        continue
      }
      if (text.length > Math.max(2000, item.text.length * 6)) {
        reject(item, '译文异常过长')
        continue
      }
      const misses = glossaryMisses(item.text, text, glossary)
      if (misses.length > 0) {
        warnings.push(`${item.field ?? item.id}：${misses.join('；')}`)
      }
      failures.delete(item.id)
      accepted.set(item.id, text)
    }
    const missing = batch.filter((item) => !accepted.has(item.id))
    if (!secondPass && missing.length > 0 && missing.length < batch.length) {
      await run(missing, true)
    }
  }

  await run(items, false)
  const failureList: TranslationBatchFailure[] = [...failures].map(([id, reason]) => ({ id, reason }))
  return {
    items: [...accepted].map(([id, text]) => ({ id, text })),
    warnings: [...new Set(warnings)].slice(0, 20),
    failures: failureList,
    usage: usageReported ? usage : undefined,
    model,
    sentBytes
  }
}
