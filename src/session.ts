import {hasCode} from './error.ts'
import type {Snapshot} from './host.ts'
import type {EnterOptions} from './room.ts'

const saveIntervalMs = 1000
/** For players, as their host may be refreshing too. */
const maxResumeMs = 10_000

/** crypto.randomUUID() is missing on plain http pages, such as a LAN address. */
export const createToken = (): string =>
  Array.from(crypto.getRandomValues(new Uint32Array(4)), part =>
    part.toString(36)
  ).join('')

// Without vowels, so no words, and without characters that look alike.
const codeAlphabet = 'BCDFGHJKLMNPQRSTVWXZ23456789'

export const createCode = (): string =>
  Array.from(
    crypto.getRandomValues(new Uint32Array(5)),
    part => codeAlphabet[part % codeAlphabet.length]
  ).join('')

/** Ignores case in the ID, as people type it. */
export const getAddress = (name: string, id: string): string =>
  `${name}-${id.toLowerCase()}`

/** Where to remember rooms. localStorage and sessionStorage fit as they are. */
export type RoomStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

/** What it takes to come back to a room. */
export type Session = {
  /** Secret: proves who we are. */
  token: string
  /** Only if we are the host. */
  snapshot?: Snapshot | undefined
}

export type SessionStore = {
  /** Returns the session of this room, and forgets it. */
  take: (id: string) => Session | undefined
  save: (id: string, session: Session) => void
  forget: (id: string) => void
  /** Saves the session for when this page or process is gone, until stopped. */
  keep: (id: string, getSession: () => Session) => () => void
}

const isPage = 'document' in globalThis

const getDefaultStorage = (): RoomStorage | null => {
  try {
    return isPage ? sessionStorage : null
  } catch {
    // Browsers can deny access to it.
    return null
  }
}

export const openSessionStore = (
  name: string,
  storage: RoomStorage | null = getDefaultStorage()
): SessionStore => {
  const getKey = (id: string): string => `tinyroom:${getAddress(name, id)}`

  /** Storage can be full or broken. That should not take the room down. */
  const attempt = <Result>(
    task: (storage: RoomStorage) => Result
  ): Result | undefined => {
    try {
      return storage ? task(storage) : undefined
    } catch (error) {
      console.error(error)
      return undefined
    }
  }

  const save = (id: string, session: Session): void =>
    attempt(storage => storage.setItem(getKey(id), JSON.stringify(session)))

  const forget = (id: string): void =>
    attempt(storage => storage.removeItem(getKey(id)))

  return {
    save,
    forget,

    // Forgotten at once, as a duplicated tab gets a copy of sessionStorage, and
    // has to be someone else.
    take: id =>
      attempt(storage => {
        const json = storage.getItem(getKey(id))
        forget(id)
        return json === null ? undefined : (JSON.parse(json) as Session)
      }),

    keep: (id, getSession) => {
      const saveNow = (): void => save(id, getSession())

      if (!storage) {
        return () => {}
      }

      if (isPage) {
        // Phones can discard a hidden page without telling it. While visible,
        // nothing is stored, for the sake of duplicated tabs.
        const update = (): void =>
          document.visibilityState === 'hidden' ? saveNow() : forget(id)

        update()
        document.addEventListener('visibilitychange', update)
        // Capturing, to go before TinyPeer closes the connections.
        addEventListener('pagehide', saveNow, true)
        return () => {
          document.removeEventListener('visibilitychange', update)
          removeEventListener('pagehide', saveNow, true)
        }
      }

      // Nothing tells us in time that a process is about to end.
      saveNow()
      const interval = setInterval(saveNow, saveIntervalMs)
      return () => clearInterval(interval)
    }
  }
}

type Entry = {
  id: string
  store: SessionStore
  /** Only when coming back. */
  saved?: Session | undefined
}

/** Calls `enter`, and makes sure that we can come back to the room later. */
export const enterWithSession = async <Result>(
  {id, store, saved}: Entry,
  getSnapshot: () => Snapshot | undefined,
  enter: (
    options: Pick<EnterOptions, 'token' | 'retryMs' | 'onWelcome' | 'onEnd'>
  ) => Promise<Result>
): Promise<Result> => {
  const token = saved?.token ?? createToken()
  let isIn = false

  // Until we are in, a refresh should not cost us what we came back with.
  const getSession = (): Session =>
    saved && !isIn ? saved : {token, snapshot: getSnapshot()}

  const keep = (): (() => void) => store.keep(id, getSession)
  let stopKeeping = saved && keep()

  const settle = (error?: unknown): void => {
    stopKeeping?.()

    if (!saved && !isIn) {
      // We never got in, so any session in the store is not ours.
      return
    }

    // We may still get in later, unlike when we left or were removed.
    if (hasCode(error, 'not-found', 'unreachable', 'taken')) {
      store.save(id, getSession())
    } else {
      store.forget(id)
    }
  }

  try {
    return await enter({
      token,
      // Hosts only connect to themselves.
      retryMs: saved && !saved.snapshot ? maxResumeMs : 0,
      onWelcome: () => {
        isIn = true
        // Again, to replace any older session of a room with this ID.
        stopKeeping?.()
        stopKeeping = keep()
      },
      onEnd: settle
    })
  } catch (error) {
    settle(error)
    throw error
  }
}
