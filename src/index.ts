import {createPeer, type Peer, type PeerOptions} from 'tinypeer'
import type {RoomDefinition} from './definition.ts'
import {hasCode, toRoomError} from './error.ts'
import {startHost, type AnyDefinition, type Host} from './host.ts'
import {createLocalLinks} from './link.ts'
import {enterRoom, type Room} from './room.ts'
import {
  createCode,
  enterWithSession,
  getAddress,
  openSessionStore,
  type RoomStorage,
  type Session,
  type SessionStore
} from './session.ts'

export {defineRoom} from './definition.ts'
export {RoomError} from './error.ts'
export type {HostRoom, Player, RoomDefinition} from './definition.ts'
export type {RoomErrorCode} from './error.ts'
export type {DeepReadonly, Room, RoomOf, RoomStatus} from './room.ts'
export type {RoomStorage} from './session.ts'

const attemptTimeoutMs = 15_000
const takenRetryDelayMs = 500
const maxTakenRetries = 10

/** TinyPeer's options, except for `id`, and where to remember the room. */
export type ConnectionOptions = Omit<PeerOptions, 'id'> & {
  /**
   * What joinRoom() needs to return to a room is kept here. Default:
   * sessionStorage, or nothing outside of web pages. Use null to keep nothing.
   */
  storage?: RoomStorage | null | undefined
}

/** Data is only optional if onJoin can do without. */
export type JoinOptions<JoinData = unknown> = ConnectionOptions &
  (undefined extends JoinData
    ? {
        /** Any JSON value, for the host's onJoin. */
        data?: JoinData
      }
    : {
        /** For the host's onJoin. Also needed to return, as our place may be gone. */
        data: JoinData
      })

export type CreateOptions<JoinData = unknown> = JoinOptions<JoinData> & {
  /** Default: a random five-character code. */
  id?: string
}

type OptionsArgs<JoinData, Options> = undefined extends JoinData
  ? [options?: Options]
  : [options: Options]

const wait = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms)
  })

/** After a refresh, the server may need a moment to notice that we left. */
const createHostPeer = async (
  options: PeerOptions,
  retries: number
): Promise<Peer> => {
  try {
    return await createPeer(options)
  } catch (cause) {
    const error = toRoomError(cause)

    if (retries && hasCode(error, 'taken')) {
      await wait(takenRetryDelayMs)
      return createHostPeer(options, retries - 1)
    }

    throw error
  }
}

type Entry = {
  name: string
  id: string
  store: SessionStore
  peerOptions: PeerOptions
  data?: unknown
  /** Only when coming back. */
  saved?: Session | undefined
}

const hostRoom = async (
  definition: AnyDefinition,
  entry: Entry
): Promise<Room> => {
  const {name, id, peerOptions, data, saved} = entry
  let host: Host | undefined

  return enterWithSession(
    entry,
    () => host?.getSnapshot(),
    async options => {
      const peer = await createHostPeer(
        {...peerOptions, id: getAddress(name, id)},
        saved ? maxTakenRetries : 0
      )

      const close = (): void => {
        host?.close()
        peer.close()
      }

      try {
        const newHost = startHost(definition, id, saved?.snapshot)
        host = newHost

        peer.onConnect(async request => {
          try {
            newHost.admit(await request.accept(), false)
          } catch {
            // They gave up, or could not get through to us.
          }
        })

        return await enterRoom({
          ...options,
          id,
          isHost: true,
          data,
          openLink: async () => {
            const [hostLink, ourLink] = createLocalLinks()
            newHost.admit(hostLink, true)
            return ourLink
          },
          onEnd: error => {
            options.onEnd(error)
            close()
          }
        })
      } catch (error) {
        close()
        throw error
      }
    }
  )
}

const visitRoom = async (entry: Entry): Promise<Room> => {
  const {name, id, peerOptions, data} = entry

  return enterWithSession(
    entry,
    () => undefined,
    options =>
      enterRoom({
        ...options,
        id,
        isHost: false,
        data,
        // A new peer each time, as the old one may be waiting to retry its
        // server.
        openLink: async () => {
          const peer = await createPeer(peerOptions)

          try {
            const connection = await peer.connect(getAddress(name, id), {
              signal: AbortSignal.timeout(attemptTimeoutMs)
            })
            return {...connection, close: peer.close}
          } catch (error) {
            peer.close()
            throw error
          }
        }
      })
  )
}

/** Creates a new room and joins it. Rejects if there already is one with this ID. */
export const createRoom = async <State, View, Messages, Events, JoinData>(
  definition: RoomDefinition<State, View, Messages, Events, JoinData>,
  ...[options]: OptionsArgs<JoinData, CreateOptions<JoinData>>
): Promise<Room<View, Messages, Events>> => {
  const {
    id = createCode(),
    data,
    storage,
    ...peerOptions
  }: CreateOptions = options ?? {}
  const {name} = definition
  const store = openSessionStore(name, storage)
  const room = await hostRoom(definition as unknown as AnyDefinition, {
    name,
    id,
    store,
    peerOptions,
    data
  })
  return room as unknown as Room<View, Messages, Events>
}

/**
 * Joins a room. If we were in it before a refresh, we return as the same player,
 * or as its host. Rejects if there is no such room, or if we can't get in.
 */
export const joinRoom = async <State, View, Messages, Events, JoinData>(
  definition: RoomDefinition<State, View, Messages, Events, JoinData>,
  id: string,
  ...[options]: OptionsArgs<JoinData, JoinOptions<JoinData>>
): Promise<Room<View, Messages, Events>> => {
  const {data, storage, ...peerOptions}: JoinOptions = options ?? {}
  const {name} = definition
  const store = openSessionStore(name, storage)
  const saved = store.take(id)
  const entry: Entry = {name, id, store, peerOptions, data, saved}
  const room = await (saved?.snapshot
    ? hostRoom(definition as unknown as AnyDefinition, entry)
    : visitRoom(entry))
  return room as unknown as Room<View, Messages, Events>
}
