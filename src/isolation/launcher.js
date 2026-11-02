(() => {
  if (globalThis.origin !== 'null' || parent === window) return
  let worker
  let workerUrl
  let port
  let started = false

  const buffers = value => {
    const found = new Set()
    const add = bytes => {
      if (bytes instanceof Uint8Array && bytes.buffer instanceof ArrayBuffer) found.add(bytes.buffer)
    }
    add(value)
    if (value?.kind === 'file') add(value.bytes)
    if (value?.kind === 'result' && Array.isArray(value.value?.packs)) {
      for (const pack of value.value.packs) if (Array.isArray(pack?.files)) for (const file of pack.files) add(file?.bytes)
    }
    return [...found]
  }

  const dispose = () => {
    worker?.terminate()
    if (workerUrl) URL.revokeObjectURL(workerUrl)
    worker = undefined
    workerUrl = undefined
  }

  const fail = message => {
    port?.postMessage({ type: 'failed', message: typeof message === 'string' ? message.slice(0, 256) : undefined })
    dispose()
  }

  window.addEventListener('pagehide', () => { dispose(); port?.close() }, { once: true })
  window.addEventListener('message', event => {
    if (started || event.source !== parent || event.ports.length !== 1) return
    const packet = event.data
    if (packet?.type !== 'adv-isolation-start' || typeof packet.source !== 'string') return
    started = true
    port = event.ports[0]
    port.onmessage = event => {
      if (event.data?.type === 'close') {
        dispose()
        port.postMessage({ type: 'closed' })
        port.close()
      } else if (event.data?.type === 'data') {
        try { worker?.postMessage(event.data.value, buffers(event.data.value)) } catch (error) { fail(error.message) }
      } else fail()
    }
    try {
      workerUrl = URL.createObjectURL(new Blob([packet.source], { type: 'text/javascript' }))
      worker = new Worker(workerUrl)
      worker.onmessage = event => {
        try { port.postMessage({ type: 'data', value: event.data }, buffers(event.data)) } catch (error) { fail(error.message) }
      }
      worker.onmessageerror = fail
      worker.onerror = event => { event.preventDefault(); fail(event.message) }
      worker.postMessage(packet.payload, buffers(packet.payload))
    } catch (error) {
      fail(error.message)
    }
  })
  parent.postMessage({ type: 'adv-isolation-ready' }, '*')
})()
