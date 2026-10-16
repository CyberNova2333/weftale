(() => {
  if (globalThis.origin !== 'null' || parent === window) return
  let worker
  let workerUrl
  let port
  let started = false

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
    if (packet?.type !== 'mr-isolation-start' || typeof packet.source !== 'string'
      || !(packet.bytes instanceof Uint8Array)) return
    started = true
    port = event.ports[0]
    port.onmessage = () => {
      dispose()
      port.postMessage({ type: 'closed' })
      port.close()
    }
    try {
      workerUrl = URL.createObjectURL(new Blob([packet.source], { type: 'text/javascript' }))
      worker = new Worker(workerUrl)
      worker.onmessage = event => {
        const result = event.data
        if (!(result instanceof Uint8Array) || !(result.buffer instanceof ArrayBuffer)) return fail()
        const bytes = result.byteOffset === 0 && result.byteLength === result.buffer.byteLength
          ? result : result.slice()
        port.postMessage({ type: 'result', bytes }, [bytes.buffer])
        dispose()
      }
      worker.onmessageerror = fail
      worker.onerror = event => { event.preventDefault(); fail(event.message) }
      worker.postMessage(packet.bytes, [packet.bytes.buffer])
    } catch (error) {
      fail(error.message)
    }
  })
  parent.postMessage({ type: 'mr-isolation-ready' }, '*')
})()
