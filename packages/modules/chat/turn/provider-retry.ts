// 只识别上游临时故障（503/限流/超时/断流等），每轮最多自动重试一次。
// 上下文溢出、输入拦截、鉴权或额度问题重试也不会好，不能算进来。
const TRANSIENT_STATUS = new Set([408, 429, 500, 502, 503, 504])
const TRANSIENT_TEXT =
  /server_error|service (?:is )?temporarily unavailable|temporarily unavailable|try again later|retry later|overloaded|rate[ _-]?limit|too many requests|gateway time-?out|bad gateway|internal server error|timed? ?out|timeout|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network error|connection reset|stream (?:ended|closed|interrupted)|模型响应中断|服务暂(?:时)?不可用|请稍后重试|限流|超时/i
const NON_RETRYABLE =
  /context (?:length|overflow|window)|context[_-]?length[_-]?exceeded|maximum context|too many tokens|token limit|input (?:is )?too long|content[_-]?(?:filter|policy)|sensitive|moderation|invalid[ _-]?(?:api[ _-]?)?key|unauthori[sz]ed|forbidden|insufficient[ _-]?(?:quota|balance)|额度不足|认证失败|无权/i

export function transientProviderError(reason: any): boolean {
  if (!reason || reason.kind === 'completed') return false
  if (/cancel|abort|interrupt|stop|supersed/i.test(String(reason.kind || ''))) return false
  const error = reason.error || reason.failure || reason
  const parts: string[] = []
  const statuses: number[] = []
  const seen = new Set<object>()
  const collect = (value: any, depth = 0) => {
    if (typeof value === 'string') parts.push(value.slice(0, 2048))
    else if (typeof value === 'number') statuses.push(value)
    else if (value && typeof value === 'object' && depth < 5 && !seen.has(value)) {
      seen.add(value)
      for (const key of ['name', 'code', 'type', 'kind', 'message', 'status', 'statusCode', 'error', 'failure', 'cause', 'response', 'details'])
        collect(value[key], depth + 1)
    }
  }
  collect(error)
  if (statuses.some((status) => TRANSIENT_STATUS.has(status))) return true
  const detail = parts.join(' ').replace(/\s+/g, ' ').trim()
  if (!detail || NON_RETRYABLE.test(detail)) return false
  if (/\b(?:HTTP|status|code)[ :=]*?(?:408|429|500|502|503|504)\b/i.test(detail)) return true
  return TRANSIENT_TEXT.test(detail)
}
