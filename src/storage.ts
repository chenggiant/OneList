import { starter, validate, type Outline } from './tree.ts'

export async function connect() {
  try {
    const response = await fetch('/api/outline', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(1500),
    })
    if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
      const remote = await response.json() as Outline
      if (remote.version !== 1 || typeof remote.nodes !== 'object') {
        throw Error('Invalid local outline')
      }
      let saving = Promise.resolve()
      return {
        initial: remote,
        save(data: Outline) {
          saving = saving.then(async () => {
            const result = await fetch('/api/outline', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(data),
            })
            if (!result.ok) throw Error('Save failed')
          })
          return saving
        },
      }
    }
  } catch (error) {
    if (error instanceof Error && /Invalid|unsupported/.test(error.message)) throw error
    // A server without the local API retains the original offline storage path.
  }
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('folio-outline', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('workspace')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(Error('Close other Folio tabs and reload'))
  })
  db.onversionchange = () => db.close()
  const saved = await new Promise<{ data: Outline; rev: number } | undefined>((resolve, reject) => {
    const req = db.transaction('workspace').objectStore('workspace').get('current')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  let rev = saved?.rev ?? 0
  return {
    initial: saved ? validate(saved.data) : starter(),
    save(data: Outline) {
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction('workspace', 'readwrite')
        const store = tx.objectStore('workspace')
        const current = store.get('revision')
        tx.oncomplete = () => {
          rev++
          resolve()
        }
        tx.onabort = () => reject(tx.error || Error('Save failed'))
        current.onsuccess = () => {
          if ((current.result ?? 0) !== rev) {
            reject(Error('Another tab changed this workspace. Export your changes before reloading.'))
            tx.abort()
            return
          }
          store.put({ data, rev: rev + 1 }, 'current')
          store.put(rev + 1, 'revision')
        }
      })
    },
  }
}
export function download(data: Outline) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'Folio-' + new Date().toISOString().replaceAll(':', '-') + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
