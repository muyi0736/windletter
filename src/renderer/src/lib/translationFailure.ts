export interface TranslationFailureClass {
  kind: 'config' | 'model' | 'timeout' | 'network' | 'protected' | 'invalid' | 'empty' | 'other'
  label: string
}

const RULES: { test: RegExp; value: TranslationFailureClass }[] = [
  {
    test: /401|403|404|未授权|API\s*key|没有启用|请先填写|模型名称|服务地址|AI 服务返回 4\d\d/i,
    value: { kind: 'config', label: '鉴权或配置' }
  },
  {
    test: /finish_reason=length|推理|思考|截断|缩小批次/i,
    value: { kind: 'model', label: '模型输出被截断' }
  },
  {
    test: /超时|timeout|aborted|abort/i,
    value: { kind: 'timeout', label: '请求超时' }
  },
  {
    test: /无法连接|fetch failed|ECONN|ENOTFOUND|EAI_AGAIN|网络|AI 服务返回 5\d\d/i,
    value: { kind: 'network', label: '网络不可达' }
  },
  {
    test: /占位符|ID 被改动/i,
    value: { kind: 'protected', label: '占位符或 ID 被改动' }
  },
  {
    test: /没有中文|异常过长/i,
    value: { kind: 'invalid', label: '译文无效' }
  },
  {
    test: /没有返回|缺少|为空|missing|没有中文/i,
    value: { kind: 'empty', label: '模型漏回条目' }
  }
]

export function classifyTranslationFailure(reason: string): TranslationFailureClass {
  const text = reason.trim()
  if (!text) return { kind: 'other', label: '其他' }
  for (const rule of RULES) {
    if (rule.test.test(text)) return rule.value
  }
  return { kind: 'other', label: '其他' }
}