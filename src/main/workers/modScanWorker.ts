import type { InstanceLoader } from '../../shared/types'
import { scanMods } from '../core/modScan'

interface ScanRequest {
  id: number
  gameDir: string
  loader: InstanceLoader
}

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  postMessage(message: unknown): void
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort

parentPort?.on('message', (event) => {
  const request = event.data as ScanRequest
  if (!request || typeof request !== 'object') return
  void scanMods(String(request.gameDir), request.loader)
    .then((result) => {
      parentPort.postMessage({ id: request.id, ok: true, result })
    })
    .catch((error) => {
      parentPort.postMessage({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : '模组扫描失败'
      })
    })
})
