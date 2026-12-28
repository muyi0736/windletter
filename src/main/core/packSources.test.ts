import { describe, expect, it } from 'vitest'
import { spreadJobsAcrossSources, type PackSourceProbe, type SourceJob } from './packSources'

const A = 'https://mod.mcimirror.top/files/1/a.jar'
const B = 'https://mediafilez.forgecdn.net/files/1/a.jar'

function probe(origin: string, kbps: number): PackSourceProbe {
  return { origin, host: new URL(origin).hostname, bytesPerMs: (kbps * 1024) / 1000, mbps: kbps / 1024 }
}

function jobs(count: number): SourceJob[] {
  return Array.from({ length: count }, () => ({ urls: [A, B], size: 1024 }))
}

describe('spreadJobsAcrossSources', () => {
  it('按测速权重把整批文件分到两条线路，而不是全压最快的一条', () => {
    const list = jobs(100)
    spreadJobsAcrossSources(list, [probe('https://mod.mcimirror.top', 300), probe('https://mediafilez.forgecdn.net', 100)])
    const primaryA = list.filter((job) => job.urls[0] === A).length
    expect(primaryA).toBeGreaterThan(60)
    expect(primaryA).toBeLessThan(90)
    expect(list.every((job) => job.urls.length === 2)).toBe(true)
  })

  it('等速时近似均分，两条线路都被用上', () => {
    const list = jobs(40)
    spreadJobsAcrossSources(list, [probe('https://mod.mcimirror.top', 200), probe('https://mediafilez.forgecdn.net', 200)])
    const primaryA = list.filter((job) => job.urls[0] === A).length
    expect(primaryA).toBe(20)
  })

  it('主线路排第一，其余候选仍按速度序保留作兜底', () => {
    const list = jobs(4)
    spreadJobsAcrossSources(list, [probe('https://mediafilez.forgecdn.net', 400), probe('https://mod.mcimirror.top', 100)])
    expect(list.filter((job) => job.urls[0] === B).length).toBe(3)
    expect(list.filter((job) => job.urls[0] === A).length).toBe(1)
    for (const job of list) {
      expect(new Set(job.urls).size).toBe(2)
      expect(job.urls[1]).toBe(job.urls[0] === B ? A : B)
    }
  })

  it('只有一个源或没有测速时不改动候选顺序', () => {
    const list = jobs(3)
    const before = list.map((job) => [...job.urls])
    spreadJobsAcrossSources(list, [probe('https://mod.mcimirror.top', 300)])
    expect(list.map((job) => job.urls)).toEqual(before)
    spreadJobsAcrossSources(list, [])
    expect(list.map((job) => job.urls)).toEqual(before)
  })

  it('缺少某条候选的文件只分配到它拥有的线路', () => {
    const list: SourceJob[] = [{ urls: [A], size: 1 }, { urls: [A, B], size: 1 }]
    spreadJobsAcrossSources(list, [probe('https://mod.mcimirror.top', 100), probe('https://mediafilez.forgecdn.net', 100)])
    expect(list[0].urls).toEqual([A])
  })
})
