import { describe, expect, it } from 'vitest'
import { thinkingParams } from './aiThinking'

describe('thinkingParams', () => {
  it('does not add parameters when following the provider default', () => {
    expect(thinkingParams('deepseek-v4.1-flash-1017', 'default')).toEqual({})
  })

  it('disables DashScope-style thinking for reasoning models', () => {
    expect(thinkingParams('deepseek-v4.1-flash-1017', 'off')).toEqual({
      enable_thinking: false
    })
    expect(thinkingParams('qwen3-max', 'off')).toEqual({ enable_thinking: false })
  })

  it('maps thinking budgets for low/medium/high', () => {
    expect(thinkingParams('qwen3-max', 'low')).toEqual({
      enable_thinking: true,
      thinking_budget: 1024
    })
    expect(thinkingParams('qwen3-max', 'medium')).toEqual({
      enable_thinking: true,
      thinking_budget: 4096
    })
    expect(thinkingParams('qwen3-max', 'high')).toEqual({
      enable_thinking: true,
      thinking_budget: 16384
    })
  })

  it('leaves non-reasoning models untouched', () => {
    expect(thinkingParams('deepseek-chat', 'off')).toEqual({})
    expect(thinkingParams('qwen-plus', 'low')).toEqual({})
    expect(thinkingParams('some-local-model', 'high')).toEqual({})
  })

  it('uses reasoning_effort for OpenAI reasoning families', () => {
    expect(thinkingParams('gpt-5', 'off')).toEqual({ reasoning_effort: 'low' })
    expect(thinkingParams('o4-mini', 'high')).toEqual({ reasoning_effort: 'high' })
  })
})