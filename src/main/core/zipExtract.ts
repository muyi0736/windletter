import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { isInsideRoot, normalizeZipEntryName, planZipExtract, zipEntryProblem } from './zipPathSafety'
import type AdmZip from 'adm-zip'

export interface SafeExtractResult {
  /** 不安全的条目说明；非 null 表示整体没有解压。 */
  unsafe: string | null
  files: number
  skipped: number
}

/**
 * 把 ZIP 解压到 dest，只落盘通过安全检查的条目。
 *
 * 不用 adm-zip 的 extractAllTo（它对路径的清洗是“尽力而为”），
 * 而是自己算出目标路径、逐条断言仍在 dest 之内，越界直接整体中止。
 */
export async function extractZipSafely(
  zip: AdmZip,
  dest: string,
  options: { onFile?: (index: number) => void } = {}
): Promise<SafeExtractResult> {
  const all = zip.getEntries()
  const fileEntries = all.filter((entry) => !entry.isDirectory)
  const plan = planZipExtract(fileEntries.map((entry) => entry.entryName))
  if (plan.unsafe) return { unsafe: plan.unsafe, files: 0, skipped: 0 }

  const byName = new Map<string, AdmZip.IZipEntry>()
  for (const entry of fileEntries) {
    const key = entry.entryName.replace(/\\/g, '/').toLowerCase()
    if (!byName.has(key)) byName.set(key, entry)
  }

  await fs.mkdir(dest, { recursive: true })
  let files = 0
  let skipped = 0
  for (const [index, item] of plan.entries.entries()) {
    // 目录条目：建出来，避免空目录丢失（例如空的 mods/）。
    const safe = normalizeZipEntryName(item.safe)
    const target = join(dest, ...safe.split('/'))
    if (zipEntryProblem(item.name) || !isInsideRoot(dest, target)) {
      return { unsafe: item.name, files, skipped }
    }
    const entry = byName.get(item.name.replace(/\\/g, '/').toLowerCase())
    if (!entry) continue
    await fs.mkdir(dirname(target), { recursive: true })
    const data = entry.getData()
    if (!data || data.length === 0) {
      // 0 字节文件也要落盘，但不能把目录占位当成文件
      await fs.writeFile(target, Buffer.alloc(0))
    } else {
      await fs.writeFile(target, data)
    }
    files += 1
    options.onFile?.(index)
  }
  for (const entry of all) {
    if (!entry.isDirectory) continue
    const safe = normalizeZipEntryName(entry.entryName)
    if (!safe) continue
    if (zipEntryProblem(entry.entryName)) continue
    const target = join(dest, ...safe.split('/'))
    if (!isInsideRoot(dest, target)) continue
    await fs.mkdir(target, { recursive: true }).catch(() => undefined)
  }
  return { unsafe: null, files, skipped }
}
