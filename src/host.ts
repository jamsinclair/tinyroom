import type {JsonValue} from 'tinypeer'
import type {HostRoom, Player, RoomDefinition} from './definition.ts'
import type {RoomErrorCode} from './error.ts'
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
import {createTracker, type Tracker} from './patch.ts'
import {createToken} from './session.ts'
import {startTicker} from './ticker.ts'

const helloTimeoutMs = 10_000
/** After a longer delay, such as a sleeping laptop, the game just resumes. */
const maxCatchUpMs = 250
/** Players who are further behind than this get no updates until they catch up. */
const maxBehindMs = 500
/** Timers with a longer delay than this run right away. */
const maxTimeoutMs = 2 ** 31 - 1

// The host handles every type of room in the same way.
export type AnyDefinition = RoomDefinition<
  unknown,
  unknown,
  Record<string, unknown>,
  Record<string, unknown>,
  unknown
>

/** A player as the host sees them. */
type Seat = {
  /** Secret: whoever has it is this player. */
  token: string
  player: Player
  isConnected: boolean
  link: Link | undefined
  /** False during onJoin. */
  hasJoined: boolean
  /** False until they have received the state that patches apply to. */
  isReady: boolean
  tracker: Tracker
  /** The state as of the last patch sent to them. */
  sentState: JsonValue
  /** How many patches they have not confirmed yet. */
  unconfirmed: number
  /** The last one measured. */
  ping: number
  /** When each ping without an answer was sent, oldest first. */
  pingsSentAt: number[]
  missedPings: number
  expiry?: ReturnType<typeof setTimeout>
}

export type Snapshot = {
  state: unknown
  seats: {id: string; token: string; isHost: boolean; isConnected: boolean}[]
  /** Secret: lets a returning host take back the room's ID. */
  peerToken?: string | undefined
}

export type Host = {
  /** Takes in a new connection, from a new or a returning player. */
  admit: (link: Link, isHost: boolean) => void
  getSnapshot: () => Snapshot
  close: () => void
}

/** Runs the caller's code. Its mistakes should not take the room down. */
const run = async (hook: () => unknown): Promise<void> => {
  try {
    await hook()
  } catch (error) {
    console.error(error)
  }
}

export const startHost = (
  definition: AnyDefinition,
  id: string,
  snapshot?: Snapshot
): Host => {
  const {
    maxPlayers = Infinity,
    tickRate = 20,
    sendRate = 20,
    reconnectMs = 30_000,
    view,
    messages = {}
  } = definition
  const seats = new Map<string, Seat>()
  const players = new Map<string, Player>()
  // Without a view everyone sees the same, so it is only compared once.
  const sharedTracker = createTracker()
  let outbox: {recipients: Seat[]; type: string; data: unknown}[] = []

  /** If this fails, the tracker keeps what it had. */
  const track = (tracker: Tracker, player?: Player): void => {
    try {
      tracker.update(view && player ? view(room.state, player) : room.state)
    } catch (error) {
      console.error(error)
    }
  }

  const maxUnconfirmed = Math.ceil((sendRate * maxBehindMs) / 1000)

  /**
   * Brings everyone up to date with the state. Whoever can't keep up is skipped,
   * and gets all of the changes at once later. Otherwise, old updates would pile
   * up in front of new ones. Messages can't wait, so their recipients need it now.
   */
  const sync = (recipients?: Set<Seat>): void => {
    const ready = [...seats.values()].filter(seat => seat.isReady)

    if (!view) {
      track(sharedTracker)
    }

    for (const seat of ready) {
      const {tracker, player, link} = seat

      if (seat.unconfirmed >= maxUnconfirmed && !recipients?.has(seat)) {
        continue
      }

      if (view) {
        track(tracker, player)
      }

      const patch = tracker.getPatch(seat.sentState)
      seat.sentState = tracker.value!

      if (patch !== undefined) {
        seat.unconfirmed++
        post(link!, [kinds.patch, patch])
      }
    }
  }

  // Messages wait for the current hook to finish, and go after the changes it
  // made. That way, players never hear about something they can't see yet.
  const flush = (): void => {
    if (!outbox.length) {
      return
    }

    const sending = outbox
    outbox = []
    sync(new Set(sending.flatMap(({recipients}) => recipients)))

    for (const {recipients, type, data} of sending) {
      for (const {isReady, link} of recipients) {
        if (isReady) {
          postMessage(link!, type, data)
        }
      }
    }
  }

  // For a player about to go, who would miss the next flush. Only theirs, as
  // others may not be ready for their messages yet, such as during onJoin.
  const flushTo = (seat: Seat): void => {
    const {isReady, link} = seat
    const theirs = outbox.filter(({recipients}) => recipients.includes(seat))

    if (!isReady || !theirs.length) {
      return
    }

    sync(new Set([seat]))

    for (const {type, data} of theirs) {
      postMessage(link!, type, data)
    }
  }

  const enqueue = (recipients: Seat[], type: string, data: unknown): void => {
    checkSize(data)
    // Copied, as the caller may go on to change it.
    outbox.push({recipients, type, data: structuredClone(data)})
    queueMicrotask(flush)
  }

  const room: HostRoom<unknown> = {
    id,
    state: snapshot ? snapshot.state : definition.state(),
    players,
    broadcast: (type, data, options) => {
      enqueue(
        [...seats.values()].filter(({player}) => player !== options?.except),
        type,
        data
      )
    }
  }

  const refuse = (link: Link, code: RoomErrorCode, reason: string): void => {
    post(link, [kinds.bye, code, reason])
    link.close()
  }

  const disconnect = (seat: Seat): void => {
    seat.link = undefined
    seat.isConnected = seat.isReady = false
    seat.pingsSentAt = []
  }

  const remove = (seat: Seat): void => {
    clearTimeout(seat.expiry)
    disconnect(seat)
    seats.delete(seat.player.id)
    players.delete(seat.player.id)
  }

  const leave = (seat: Seat): void => {
    remove(seat)
    void run(() => definition.onLeave?.(room, seat.player))
  }

  const expireLater = (seat: Seat): void => {
    if (reconnectMs > maxTimeoutMs) {
      return
    }

    seat.expiry = setTimeout(() => leave(seat), reconnectMs)
  }

  const drop = (seat: Seat): void => {
    disconnect(seat)
    void run(() => definition.onConnectionChange?.(room, seat.player))

    // They could have been kicked just now.
    if (seats.has(seat.player.id)) {
      expireLater(seat)
    }
  }

  const addSeat = (
    playerId: string,
    token: string,
    isHost: boolean,
    hasJoined: boolean
  ): Seat => {
    const seat: Seat = {
      token,
      isConnected: false,
      link: undefined,
      hasJoined,
      isReady: false,
      tracker: view ? createTracker() : sharedTracker,
      sentState: null,
      unconfirmed: 0,
      ping: 0,
      pingsSentAt: [],
      missedPings: 0,
      player: {
        id: playerId,
        isHost,
        get isConnected() {
          return seat.isConnected
        },
        get ping() {
          const [oldest] = seat.pingsSentAt
          // An answer that is still on its way took at least this long.
          return oldest === undefined
            ? seat.ping
            : Math.max(seat.ping, Math.round(performance.now() - oldest))
        },
        send: (type, data) => enqueue([seat], type, data),
        kick: (reason = 'Removed by the host') => {
          if (seats.get(playerId) !== seat) {
            return
          }

          flushTo(seat)
          const {link} = seat

          // Whoever is refused was never in the room, so they can't leave it.
          if (seat.hasJoined) {
            leave(seat)
          } else {
            remove(seat)
          }

          if (link) {
            refuse(link, 'kicked', reason)
          }
        }
      }
    }
    seats.set(playerId, seat)
    players.set(playerId, seat.player)
    return seat
  }

  /** Returns their seat, unless they are not welcome. */
  const greet = (
    link: Link,
    message: unknown,
    isHost: boolean
  ): Seat | undefined => {
    const [kind, token, data, playerId] = Array.isArray(message)
      ? (message as unknown[])
      : []

    if (kind !== kinds.hello || typeof token !== 'string') {
      link.close()
      return undefined
    }

    const known = [...seats.values()].find(seat => seat.token === token)
    const isNew = !known

    if (!known) {
      if (playerId) {
        refuse(link, 'expired', 'Away for too long')
        return undefined
      }

      if (seats.size >= maxPlayers) {
        refuse(link, 'full', 'The room is full')
        return undefined
      }
    }

    const seat = known ?? addSeat(createToken(), token, isHost, false)
    const {player} = seat
    const wasConnected = seat.isConnected
    const oldLink = seat.link
    clearTimeout(seat.expiry)
    // Replaced before closing the old one, which would drop them otherwise.
    seat.link = link

    if (oldLink) {
      // Often a lost connection that we had not noticed yet. If it is another
      // tab with the same session, it should not fight for the place.
      refuse(oldLink, 'expired', 'Your place is in use elsewhere')
    }

    seat.isConnected = true
    seat.isReady = false
    seat.pingsSentAt = []
    seat.missedPings = 0

    const fail = (): void => player.kick('Something went wrong')

    if (isNew) {
      void (async () => {
        try {
          // It could be async, even if it should not be.
          const result: unknown = definition.onJoin?.(room, player, data)
          await result
        } catch (error) {
          // Logged first, as onLeave could fail because of it.
          console.error(error)
          fail()
        }
      })()
    } else if (!wasConnected) {
      void run(() => definition.onConnectionChange?.(room, player))
    }

    // Kicked by one of the hooks.
    if (seat.link !== link) {
      return undefined
    }

    seat.hasJoined = true
    sync()

    if (view) {
      track(seat.tracker, player)
    }

    // The view failed, and there is no earlier one to make do with.
    if (seat.tracker.value === undefined) {
      if (isNew) {
        fail()
      } else {
        // They will try again, and may have a whole game to lose.
        drop(seat)
        link.close()
      }

      return undefined
    }

    seat.sentState = seat.tracker.value
    seat.unconfirmed = 0
    post(link, [kinds.hello, player.id, seat.sentState])
    seat.isReady = true
    return seat
  }

  const handleMessage = (seat: Seat, type: unknown, data: unknown): void => {
    // Players can send anything, including names such as `constructor`.
    if (typeof type === 'string' && Object.hasOwn(messages, type)) {
      void run(() => messages[type]!(room, seat.player, data))
    }
  }

  const tickMs = 1000 / tickRate
  const sendMs = 1000 / sendRate
  let lastWakeAt = performance.now()
  let lastPingAt = lastWakeAt
  let nextSendAt = lastWakeAt + sendMs
  /** Time that passed but has not been simulated yet. */
  let owedMs = 0

  const pingAll = (): void => {
    for (const seat of seats.values()) {
      const {link} = seat

      if (!link) {
        continue
      }

      if (seat.missedPings++ < maxMissedPings) {
        post(link, [kinds.ping, seat.player.ping])
        seat.pingsSentAt.push(performance.now())
      } else {
        drop(seat)
        link.close()
      }
    }
  }

  // Timers are never exact, so this decides what is due each time it wakes up.
  const wakeMs = definition.onTick ? Math.min(tickMs, sendMs) : sendMs
  const stopTicker = startTicker(wakeMs, () => {
    const now = performance.now()
    owedMs = Math.min(owedMs + now - lastWakeAt, Math.max(maxCatchUpMs, tickMs))
    lastWakeAt = now

    for (; owedMs >= tickMs; owedMs -= tickMs) {
      void run(() => definition.onTick?.(room, 1 / tickRate))
    }

    if (now - lastPingAt >= pingIntervalMs) {
      lastPingAt = now
      pingAll()
    }

    if (now >= nextSendAt) {
      // Counts from when it was due, so that being late does not add up.
      nextSendAt = Math.max(nextSendAt + sendMs, now)
      sync()
    }
  })

  // Everyone was cut off when the host's page went away.
  // All seats first, so that the hook sees the whole room.
  const restored = (snapshot?.seats ?? []).map(saved => ({
    saved,
    seat: addSeat(saved.id, saved.token, saved.isHost, true)
  }))

  for (const {saved, seat} of restored) {
    // Kicked by an earlier hook.
    if (!seats.has(saved.id)) {
      continue
    }

    if (saved.isConnected) {
      drop(seat)
    } else {
      expireLater(seat)
    }
  }

  return {
    admit: (link, isHost) => {
      let seat: Seat | undefined
      let hasSaidHello = false
      const deadline = setTimeout(() => link.close(), helloTimeoutMs)

      link.onClose(() => {
        clearTimeout(deadline)

        if (seat?.link === link) {
          drop(seat)
        }
      })

      link.onMessage((message: unknown, type) => {
        if (!hasSaidHello) {
          hasSaidHello = true
          clearTimeout(deadline)
          seat = greet(link, message, isHost)
          return
        }

        // Left, or back on another link.
        if (seat?.link !== link) {
          return
        }

        seat.missedPings = 0

        if (isBinary(message)) {
          handleMessage(seat, type, message)
        } else if (Array.isArray(message)) {
          const [kind, ...rest] = message as unknown[]

          if (kind === kinds.message) {
            handleMessage(seat, rest[0], rest[1])
          } else if (kind === kinds.ack) {
            seat.unconfirmed = Math.max(0, seat.unconfirmed - 1)
          } else if (kind === kinds.ping) {
            // Links keep the order, so this answers the oldest one.
            const sentAt = seat.pingsSentAt.shift()

            if (sentAt !== undefined) {
              seat.ping = Math.round(performance.now() - sentAt)
            }
          } else if (kind === kinds.bye) {
            leave(seat)
            link.close()
          }
        }
      })
    },

    getSnapshot: () => ({
      state: room.state,
      seats: [...seats.values()].map(({player, token, isConnected}) => ({
        id: player.id,
        token,
        isHost: player.isHost,
        isConnected
      }))
    }),

    close: () => {
      stopTicker()

      for (const seat of seats.values()) {
        const {link} = seat
        remove(seat)

        if (link) {
          refuse(link, 'closed', 'The host closed the room')
        }
      }
    }
  }
}
