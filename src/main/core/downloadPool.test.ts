import { describe, expect, it, vi } from 'vitest'

/**
 * 下载池的容错约定：一个文件失败不能终止整批，只对它换线路补跑。
 * 慢线路尾部常见 1–2 个文件 stall，旧逻辑会让 872MB 里差 250KB 的整包报失败。
 */
const state = vi.hoisted(() => ({ calls: new Map<string, number>() }))

vi.mock('./net', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./net')>()
  return {
    ...actual,
    downloadFile: async (_urls: string[], dest: string, opts: { onBytes?: (n: number) => void }) => {
      const n = (state.calls.get(dest) ?? 0) + 1
      state.calls.set(dest, n)
      // bad.jar 前 2 次失败，第 3 次成功；never.jar 永远失败；其余一次成功。
      if (dest.endsWith('gone.jar')) throw new Error('线路不可用：HTTP 404')
      if (dest.endsWith('never.jar')) throw new Error('下载停滞，正在切换线路')
      if (dest.endsWith('bad.jar') && n < 3) throw new Error('下载停滞，正在切换线路')
      opts.onBytes?.(10)
    }
  }
})

const { runDownloadPool } = await import('./downloadPool')

const signal = new AbortController().signal

describe('runDownloadPool', () => {
  it('单个文件失败不终止整批，补跑后整体成功', async () => {
    state.calls.clear()
    const jobs = ['a.jar', 'b.jar', 'bad.jar'].map((name) => ({
      urls: [`https://a.example/${name}`, `https://b.example/${name}`],
      destination: `C:/tmp/${name}`,
      size: 10
    }))
    const result = await runDownloadPool(jobs, { concurrency: 3, signal })
    expect(result.detail.current).toBe(3)
    expect(result.detail.bytesDone).toBe(30)
    expect(state.calls.get('C:/tmp/bad.jar')).toBe(3)
    expect(state.calls.get('C:/tmp/a.jar')).toBe(1)
  })

  it('重试仍失败时抛出汇总错误并指出剩余文件', async () => {
    state.calls.clear()
    const jobs = [
      {
        urls: ['https://a.example/never.jar', 'https://b.example/never.jar'],
        destination: 'C:/tmp/never.jar',
        size: 10
      }
    ]
    await expect(runDownloadPool(jobs, { concurrency: 1, signal })).rejects.toThrow(/never\.jar/)
  })

  it('源站 404 的文件不重试，作为缺失返回且不影响其它文件', async () => {
    state.calls.clear()
    const jobs = ['ok.jar', 'gone.jar'].map((name) => ({
      urls: [`https://a.example/${name}`],
      destination: `C:/tmp/${name}`,
      size: 10
    }))
    const result = await runDownloadPool(jobs, { concurrency: 2, signal })
    expect(result.detail.current).toBe(1)
    expect(result.missing.map((item) => item.label)).toEqual(['gone.jar'])
    // 404 视为永久失败，只请求一次
    expect(state.calls.get('C:/tmp/gone.jar')).toBe(1)
  })
})
