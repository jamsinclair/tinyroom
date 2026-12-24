/**
 * Like setInterval(), but from a worker where possible. Browsers slow down the
 * timers of background tabs, which would slow the whole room down whenever the
 * host looks at another tab. Returns a function that stops it.
 */
export const startTicker = (
  intervalMs: number,
  onTick: () => void
): (() => void) => {
  let interval: ReturnType<typeof setInterval> | undefined
  let worker: Worker | undefined

  const useInterval = (): void => {
    worker = undefined
    interval ??= setInterval(onTick, intervalMs)
  }

  // Node has no Worker, and does not slow down timers either.
  if (globalThis.Worker) {
    const url = URL.createObjectURL(
      new Blob([`setInterval(() => postMessage(0), ${intervalMs})`])
    )

    try {
      worker = new Worker(url)
      worker.onmessage = onTick
      // A content security policy may forbid it, in some browsers only later.
      worker.onerror = useInterval
    } catch {
      useInterval()
    }
  } else {
    useInterval()
  }

  return () => {
    worker?.terminate()
    clearInterval(interval)
  }
}
