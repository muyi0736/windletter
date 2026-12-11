import type { KubeJsIndexProgress, KubeJsIndexStatus } from '../../shared/types'
import { buildKubeJsIndex } from '../core/kubeJsIndex'

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  postMessage(message: unknown): void
}

const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort

parentPort?.on('message', (event) => {
  const request = event.data as { id?: number; instanceId?: string }
  if (!request || typeof request.id !== 'number' || !request.instanceId) return
  const id = request.id
  void buildKubeJsIndex(request.instanceId, (progress: KubeJsIndexProgress) => {
    parentPort.postMessage({ id, type: 'progress', progress })
  })
    .then((status: KubeJsIndexStatus) => {
      parentPort.postMessage({ id, type: 'result', status })
    })
    .catch((error) => {
      parentPort.postMessage({
        id,
        type: 'error',
        error: error instanceof Error ? error.message : 'KubeJS 索引失败'
      })
    })
})
