import type {JsonValue} from 'tinypeer'
import type {MessageArgs, RoomDefinition} from './definition.ts'
import {hasCode, RoomError, toRoomError, type RoomErrorCode} from './error.ts'
import {
  checkSize,
  isBinary,
  kinds,
  maxMissedPings,
  pingIntervalMs,
  post,
  postMessage,
  type Link
} from './link.ts'
import {applyPatch, diff, type Patch} from './patch.ts'

const minRetryDelayMs = 250
const maxRetryDelayMs = 30_000

type Unsubscribe = () => void

export type RoomStatus = 'connected' | 'reconnecting' | 'closed'

export type DeepReadonly<Value> = Value extends (...args: never) => unknown
  ? Value
  : Value extends object
    ? {readonly [Key in keyof Value]: DeepReadonly<Value[Key]>}
    : Value

/** A room as its players see it. */
export type Room<
  View = unknown,
  Messages = Record<string, unknown>,
  Events = Record<string, unknown>
> = {
  /** What others need to join. */
  readonly id: string
  readonly playerId: string
  readonly isHost: boolean
  readonly status: RoomStatus
  /** Round trip to the host in milliseconds, or 0 if not measured yet. */
  readonly ping: number
  /** Replaced on every change, except for the parts that stay the same. */
  readonly state: DeepReadonly<View>
  onChange: (
    handler: (
      state: DeepReadonly<View>,
      previous: DeepReadonly<View>
    ) => unknown
  ) => Unsubscribe
  /** Sends up to 1 MiB to the host. Lost if not connected. */
  send: <Type extends keyof Messages & string>(
    ...args: MessageArgs<Messages, Type>
  ) => void
  /** Handles a message from the host. */
  on: <Type extends keyof Events & string>(
    type: Type,
    handler: (data: Events[Type]) => unknown
  ) => Unsubscribe
  onStatusChange: (
    handler: (status: RoomStatus, error?: RoomError) => unknown
  ) => Unsubscribe
  /** Gives up our place. If we are the host, this closes the room. */
  leave: () => void
}

/** The type of the rooms of a definition, as `RoomOf<typeof game>`. */
export type RoomOf<Definition> =
  Definition extends RoomDefinition<
    infer _State,
    infer View,
    infer Messages,
    infer Events,
    infer _JoinData
  >
    ? Room<View, Messages, Events>
    : never

export type EnterOptions = {
  id: string
  isHost: boolean
  /** Secret: proves who we are when we come back. */
  token: string
  data?: unknown
  /** How long to keep trying to get in. Default: a single attempt. */
  retryMs?: number
  openLink: () => Promise<Link>
  /** Each time the host lets us in. */
  onWelcome?: () => void
  /** Runs before the status handlers, which may want to come back at once. */
  onEnd: (error?: RoomError) => void
}

const createListeners = <Args extends unknown[]>(): {
  add: (handler: (...args: Args) => unknown) => Unsubscribe
  call: (...args: Args) => void
} => {
  const handlers = new Set<(...args: Args) => Promise<void>>()

  return {
    add: handler => {
      // Async so that a throwing handler doesn't get in the way of the others.
      const run = async (...args: Args): Promise<void> => {
        await handler(...args)
      }
      handlers.add(run)
      return () => {
        handlers.delete(run)
      }
    },
    call: (...args) => {
      for (const handler of handlers) {
        void handler(...args)
      }
    }
  }
}

/** The host may be refreshing, or either of us may be offline for a moment. */
const isRetryable = (error: unknown): boolean =>
  hasCode(error, 'not-found', 'unreachable')

/** Resolves once the host has let us in. */
export const enterRoom = async ({
  id,
  isHost,
  token,
  data,
  retryMs = 0,
  openLink,
  onWelcome,
  onEnd
}: EnterOptions): Promise<Room> => {
  type State = Room['state']
  const changes = createListeners<[state: State, previous: State]>()
  const statusChanges =
    createListeners<[status: RoomStatus, error?: RoomError]>()
  const events = new Map<
    string,
    ReturnType<typeof createListeners<[data: unknown]>>
  >()
  let status: RoomStatus = 'connected'
  /** Empty until we are in. After that, only this very place will do. */
  let playerId = ''
  let state: JsonValue = null
  let ping = 0
  /** Only set while connected. */
  let link: Link | undefined
  let stopWaiting = (): void => {}

  const setStatus = (newStatus: RoomStatus, error?: RoomError): void => {
    status = newStatus
    statusChanges.call(status, ...(error ? [error] : []))
  }

  const setState = (patch: Patch | undefined): void => {
    if (patch !== undefined) {
      const previous = state
      state = applyPatch(state, patch)
      changes.call(state as State, previous as State)
    }
  }

  const end = (error?: RoomError): void => {
    link = undefined
    status = 'closed'
    stopWaiting()
    onEnd(error)
    setStatus(status, error)
  }

  const connect = async (): Promise<void> => {
    const newLink = await openLink()

    // We may have left in the meantime.
    if (status === 'closed') {
      newLink.close()
      return
    }

    await new Promise<void>((resolve, reject) => {
      let missedPings = 0
      let isOver = false

      /** Without an error, it was only the connection. */
      const lose = (error?: RoomError): void => {
        if (isOver) {
          return
        }

        isOver = true
        clearInterval(watchdog)
        newLink.close()

        if (link !== newLink) {
          // Up to whoever is waiting for this connection.
          reject(
            error ??
              new RoomError('unreachable', 'Lost the connection to the host')
          )
          return
        }

        link = undefined

        if (error) {
          end(error)
        } else {
          void reconnect()
        }
      }

      const watchdog = setInterval(() => {
        // Counted instead of timed, or waking from sleep would look like a loss.
        if (++missedPings > maxMissedPings) {
          lose()
        }
      }, pingIntervalMs)

      newLink.onClose(() => lose())
      newLink.onMessage((message: unknown, type) => {
        missedPings = 0

        if (isOver) {
          return
        }

        if (isBinary(message)) {
          events.get(type as string)?.call(message)
          return
        }

        const [kind, first, second] = message as [number, ...JsonValue[]]

        if (status === 'closed') {
          // We left before the host answered.
          post(newLink, [kinds.bye])
          lose()
        } else if (kind === kinds.hello) {
          link = newLink
          playerId = first as string
          onWelcome?.()
          resolve()
          setState(diff(state, second!))
        } else if (kind === kinds.patch) {
          post(newLink, [kinds.ack])
          setState(first as Patch)
        } else if (kind === kinds.message) {
          events.get(first as string)?.call(second)
        } else if (kind === kinds.ping) {
          ping = first as number
          post(newLink, [kinds.ping])
        } else if (kind === kinds.bye) {
          lose(new RoomError(first as RoomErrorCode, second as string))
        }
      })

      post(newLink, [kinds.hello, token, data ?? null, playerId])
    })
  }

  /** Rejects with the last error. Resolves early if we leave. */
  const keepConnecting = async (limitMs: number): Promise<void> => {
    const startedAt = performance.now()
    let delay: number

    while (status !== 'closed') {
      try {
        await connect()
        return
      } catch (cause) {
        const error = toRoomError(cause)
        const elapsed = performance.now() - startedAt
        // In proportion, to not miss the end of the time that we have.
        delay = Math.min(
          Math.max(elapsed / 4, minRetryDelayMs),
          maxRetryDelayMs
        )

        if (
          (status as RoomStatus) === 'closed' ||
          !isRetryable(error) ||
          elapsed + delay > limitMs
        ) {
          throw error
        }
      }

      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, delay)
        stopWaiting = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
  }

  const reconnect = async (): Promise<void> => {
    setStatus('reconnecting')

    try {
      await keepConnecting(Infinity)

      if (status === 'reconnecting') {
        setStatus('connected')
      }
    } catch (error) {
      if (status === 'reconnecting') {
        end(error as RoomError)
      }
    }
  }

  checkSize(data)
  await keepConnecting(retryMs)

  return {
    id,
    isHost,

    get playerId() {
      return playerId
    },

    get status() {
      return status
    },

    get ping() {
      return ping
    },

    get state() {
      return state as State
    },

    onChange: changes.add as Room['onChange'],
    onStatusChange: statusChanges.add,

    send: (type, data) => {
      checkSize(data)

      if (link) {
        postMessage(link, type, data)
      }
    },

    on: (type, handler) => {
      const listeners = events.get(type) ?? createListeners<[data: unknown]>()
      events.set(type, listeners)
      return listeners.add(handler)
    },

    leave: () => {
      if (status === 'closed') {
        return
      }

      const oldLink = link
      end()

      if (oldLink) {
        post(oldLink, [kinds.bye])
        oldLink.close()
      }
    }
  }
}
