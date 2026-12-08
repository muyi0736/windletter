import type { AiThinkingMode } from '../../shared/types'

/**
 * 不同 OpenAI 兼容服务商对“思考”的暴露方式不同：
 * - DashScope/Qwen/DeepSeek：enable_thinking + thinking_budget
 * - OpenAI o 系列 / GPT-5：reasoning_effort
 * 非推理模型不发送任何额外字段，避免 400。
 * 返回空对象表示“不干预，跟随服务端默认”。
 */
export function thinkingParams(
  model: string,
  mode: AiThinkingMode
): Record<string, unknown> {
  if (mode === 'default') return {}
  if (/^(?:o[1-5]|gpt-5)/i.test(model)) {
    return { reasoning_effort: mode === 'off' ? 'low' : mode }
  }
  if (!/(?:deepseek-(?:v3\.[12]|v4|r1)|qwen3|qwq|thinking|reason)/i.test(model)) {
    return {}
  }
  if (mode === 'off') return { enable_thinking: false }
  return {
    enable_thinking: true,
    thinking_budget: mode === 'low' ? 1024 : mode === 'medium' ? 4096 : 16384
  }
}