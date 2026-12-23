import { parentPort, workerData } from 'node:worker_threads'
import { createSessionStore } from '../../packages/modules/chat/store/sessions.ts'

parentPort.once('message', () => {
  for (let i = 0; i < 20; i++) {
    const botId = workerData + '-' + i
    const store = createSessionStore({
      getConfig: () => ({}),
      scope: { platform: 'qq', botId },
    })
    store.updateMap((state) => {
      state.chats['private:100#qq/' + botId] = { sessionId: botId }
      return true
    })
  }
})
parentPort.postMessage('ready')
