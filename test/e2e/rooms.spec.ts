import {
  chromium,
  expect,
  firefox,
  test as base,
  type Browser,
  type BrowserContext,
  type Page
} from '@playwright/test'
import {RTCPeerConnection} from 'werift'
import {
  startFileServer,
  startPeerServer,
  startProxy,
  type SignalingServer
} from '../servers.ts'
import type {RoomOf} from '../../src/index.ts'
import type {game} from './game.js'

type Library = typeof import('../../src/index.ts')
type Context = Library & {
  game: typeof game
  room: RoomOf<typeof game>
  statuses: string[]
}
type Method = 'createRoom' | 'joinRoom'

type Client = {
  page: Page
  /** Runs inside the page. It cannot use outside variables. */
  run: <Result, Argument = undefined>(
    task: (context: Context, argument: Argument) => Result | Promise<Result>,
    argument?: Argument
  ) => Promise<Result>
  /** Resolves with an error code, or nothing if it worked. */
  enter: (
    method: Method,
    id: string,
    name: string
  ) => Promise<string | undefined>
}

type Fixtures = {
  signaling: SignalingServer
  open: (context: BrowserContext) => Promise<Client>
  toClient: (page: Page) => Promise<Client>
  contexts: Record<'chromium' | 'firefox', () => Promise<BrowserContext>>
}

const test = base.extend<
  Fixtures,
  {fileServerUrl: string; browsers: Record<'chromium' | 'firefox', Browser>}
>({
  fileServerUrl: [
    async ({}, use) => {
      const server = await startFileServer()
      await use(server.url)
      await server.close()
    },
    {scope: 'worker'}
  ],

  browsers: [
    async ({}, use) => {
      // Local addresses are hidden behind mDNS names by default, which the two
      // browsers cannot always resolve for each other.
      const browsers = {
        chromium: await chromium.launch({
          args: ['--disable-features=WebRtcHideLocalIpsWithMdns']
        }),
        firefox: await firefox.launch({
          firefoxUserPrefs: {
            'media.peerconnection.ice.obfuscate_host_addresses': false
          }
        })
      }
      await use(browsers)
      await browsers.chromium.close()
      await browsers.firefox.close()
    },
    {scope: 'worker'}
  ],

  contexts: async ({browsers}, use) => {
    const created: BrowserContext[] = []
    const create = async (browser: Browser): Promise<BrowserContext> => {
      const context = await browser.newContext()
      created.push(context)
      return context
    }
    await use({
      chromium: () => create(browsers.chromium),
      firefox: () => create(browsers.firefox)
    })
    await Promise.all(created.map(context => context.close()))
  },

  signaling: async ({}, use) => {
    // By default it takes over 5 seconds to report that a peer is not online.
    const server = await startPeerServer({
      expire_timeout: 500,
      cleanup_out_msgs: 100
    })
    await use(server)
    await server.close()
  },

  toClient: async ({signaling}, use) => {
    await use(async page => {
      const run: Client['run'] = async (task, argument) => {
        const context = await page.waitForFunction(
          () => (window as unknown as {context: Context}).context
        )
        return page.evaluate(
          ({context, source, argument}) =>
            // Playwright passes a single argument, but tasks take two.
            // oxlint-disable-next-line no-eval
            (0, eval)(`(${source})`)(context, argument),
          {context, source: task.toString(), argument}
        )
      }

      return {
        page,
        run,
        enter: (method, id, name) =>
          run(
            async (context, {method, id, name, server}) => {
              // No ICE servers: tests must not depend on the network.
              const options = {data: name, server, rtcConfig: {iceServers: []}}

              try {
                context.room = await (method === 'createRoom'
                  ? context.createRoom(context.game, {...options, id})
                  : context[method](context.game, id, options))
              } catch (error) {
                return String((error as {code?: string}).code ?? error)
              }

              context.statuses = []
              context.room.onStatusChange((status, error) =>
                context.statuses.push(
                  error ? `${status} ${error.code}` : status
                )
              )
              return undefined
            },
            {method, id, name, server: signaling.url}
          )
      }
    })
  },

  open: async ({fileServerUrl, toClient}, use) => {
    await use(async context => {
      const page = await context.newPage()
      page.on('pageerror', error => console.error(error))

      await page.goto(`${fileServerUrl}/test/e2e/page.html`)
      return toClient(page)
    })
  }
})

const getPlayers = (client: Client) =>
  client.run(({room}) =>
    Object.values(room.state.players)
      .map(({name, online}) => (online ? name : `(${name})`))
      .toSorted()
      .join(' ')
  )

const getStatuses = (client: Client) => client.run(({statuses}) => statuses)
const getPlayerId = (client: Client) => client.run(({room}) => room.playerId)
const getStoredKeys = ({page}: Client) =>
  page.evaluate(() => Object.keys(sessionStorage))

const setVisibility = (
  {page}: Pick<Client, 'page'>,
  state: DocumentVisibilityState
) =>
  page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', {
      value: state,
      configurable: true
    })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)

const getCount = (client: Client) => client.run(({room}) => room.state.count)

for (const [hostName, clientName] of [
  ['chromium', 'chromium'],
  ['chromium', 'firefox'],
  ['firefox', 'chromium']
] as const) {
  test(`plays between ${hostName} and ${clientName}`, async ({
    contexts,
    open
  }) => {
    const host = await open(await contexts[hostName]())
    const client = await open(await contexts[clientName]())
    expect(await client.enter('joinRoom', 'room', 'Bob')).toBe('not-found')
    expect(await host.enter('createRoom', 'room', 'Ann')).toBeUndefined()
    expect(await client.enter('createRoom', 'room', 'Bob')).toBe('taken')
    expect(await client.enter('joinRoom', 'room', 'Bob')).toBeUndefined()
    await expect.poll(() => getPlayers(host)).toBe('Ann Bob')

    await host.run(({room}) => room.send('add', 1))
    await client.run(({room}) => room.send('add', 2))
    await expect.poll(() => getCount(host)).toBe(3)
    await expect.poll(() => getCount(client)).toBe(3)

    for (const {run} of [host, client]) {
      expect(
        await run(async ({room}) => {
          const echo = (data: unknown): Promise<unknown> =>
            new Promise(resolve => {
              const stop = room.on('echo', data => {
                stop()
                resolve(data)
              })
              room.send('echo', data)
            })
          const bytes = (await echo(
            new Uint8Array(200_000).fill(7)
          )) as Uint8Array
          return [
            await echo({a: [1, 'é']}),
            bytes instanceof Uint8Array,
            bytes.length,
            bytes.at(-1)
          ]
        })
      ).toEqual([{a: [1, 'é']}, true, 200_000, 7])
    }

    await expect
      .poll(() => client.run(({room}) => room.ping))
      .toBeGreaterThan(0)

    await host.run(({room}) => room.leave())
    await expect.poll(() => getStatuses(client)).toEqual(['closed closed'])
    expect(await client.enter('joinRoom', 'room', 'Bob')).toBe('not-found')
  })
}

for (const name of ['chromium', 'firefox'] as const) {
  test(`${name} players keep their place when they refresh`, async ({
    contexts,
    open
  }) => {
    const host = await open(await contexts[name]())
    const client = await open(await contexts[name]())
    await host.enter('createRoom', 'room', 'Ann')
    await client.enter('joinRoom', 'room', 'Bob')
    const playerId = await getPlayerId(client)

    await client.page.reload()
    await expect.poll(() => getPlayers(host)).toBe('(Bob) Ann')
    // The place is still taken, but only for others.
    const other = await open(await contexts[name]())
    expect(await other.enter('joinRoom', 'room', 'Cat')).toBe('full')
    expect(await client.enter('joinRoom', 'another', 'Bob')).toBe('not-found')
    // Typed by hand, so in another case. The new name is for onJoin only.
    expect(await client.enter('joinRoom', 'ROOM', 'Dan')).toBeUndefined()
    await expect.poll(() => getPlayers(host)).toBe('Ann Bob')
    expect(await getPlayerId(client)).toBe(playerId)

    await client.run(({room}) => room.leave())
    await expect.poll(() => getPlayers(host)).toBe('Ann')
    await client.page.reload()
    expect(await client.enter('joinRoom', 'room', 'Dan')).toBeUndefined()
    await expect.poll(() => getPlayers(host)).toBe('Ann Dan')
    expect(await getPlayerId(client)).not.toBe(playerId)
  })

  test(`${name} hosts can refresh without ending the game`, async ({
    contexts,
    open
  }) => {
    const host = await open(await contexts[name]())
    const client = await open(await contexts[name]())
    await host.enter('createRoom', 'room', 'Ann')
    await client.enter('joinRoom', 'room', 'Bob')
    await client.run(({room}) => room.send('add', 5))
    await expect.poll(() => getCount(host)).toBe(5)
    const ids = [await getPlayerId(host), await getPlayerId(client)]

    await host.page.reload()
    await expect.poll(() => getStatuses(client)).toEqual(['reconnecting'])
    expect(await host.enter('joinRoom', 'room', 'Dan')).toBeUndefined()
    expect(await host.run(({room}) => room.isHost)).toBe(true)
    await expect
      .poll(() => getStatuses(client))
      .toEqual(['reconnecting', 'connected'])
    await expect.poll(() => getPlayers(client)).toBe('Ann Bob')
    expect(await getCount(client)).toBe(5)
    expect([await getPlayerId(host), await getPlayerId(client)]).toEqual(ids)
  })
}

test('players can return before their host does', async ({contexts, open}) => {
  const host = await open(await contexts.chromium())
  const client = await open(await contexts.chromium())
  await host.enter('createRoom', 'room', 'Ann')
  await client.enter('joinRoom', 'room', 'Bob')
  const ids = [await getPlayerId(host), await getPlayerId(client)]

  await Promise.all([host.page.reload(), client.page.reload()])
  const joining = client.enter('joinRoom', 'room', 'Bob')
  // Long enough for the first attempt to find no room.
  await host.page.waitForTimeout(1500)
  expect(await host.enter('joinRoom', 'room', 'Ann')).toBeUndefined()
  expect(await joining).toBeUndefined()
  await expect.poll(() => getPlayers(host)).toBe('Ann Bob')
  await expect.poll(() => getPlayers(client)).toBe('Ann Bob')
  expect([await getPlayerId(host), await getPlayerId(client)]).toEqual(ids)
})

test('frees the room ID when the state cannot be created', async ({
  contexts,
  open,
  signaling
}) => {
  const host = await open(await contexts.chromium())
  expect(
    await host.run(async ({createRoom, game}, server) => {
      const state = (): never => {
        throw new Error('No state')
      }

      try {
        await createRoom({...game, state}, {id: 'room', data: 'Ann', server})
        return undefined
      } catch (error) {
        return (error as Error).message
      }
    }, signaling.url)
  ).toBe('No state')
  // The server may need a moment to notice.
  await expect
    .poll(() => host.enter('createRoom', 'room', 'Ann'))
    .toBeUndefined()
})

test('joins a new room with the ID of an old one as someone new', async ({
  contexts,
  open
}) => {
  const host = await open(await contexts.chromium())
  const client = await open(await contexts.chromium())
  await host.enter('createRoom', 'room', 'Ann')
  await client.enter('joinRoom', 'room', 'Bob')
  const playerId = await getPlayerId(client)
  await client.page.reload()
  await host.run(({room}) => room.leave())
  await expect
    .poll(() => host.enter('createRoom', 'room', 'Ann'))
    .toBeUndefined()

  expect(await client.enter('joinRoom', 'room', 'Dan')).toBeUndefined()
  await expect.poll(() => getPlayers(host)).toBe('Ann Dan')
  expect(await getPlayerId(client)).not.toBe(playerId)
})

test('can try again when the server is unreachable', async ({
  contexts,
  open
}) => {
  const host = await open(await contexts.chromium())
  await host.enter('createRoom', 'room', 'Ann')
  await host.run(({room}) => room.send('add', 5))
  await expect.poll(() => getCount(host)).toBe(5)
  await host.page.reload()
  expect(
    await host.run(async ({game, joinRoom}) => {
      try {
        await joinRoom(game, 'room', {
          data: 'Ann',
          server: 'http://127.0.0.1:1'
        })
        return undefined
      } catch (error) {
        return (error as {code: string}).code
      }
    })
  ).toBe('unreachable')
  expect(await host.enter('joinRoom', 'room', 'Ann')).toBeUndefined()
  expect(await getCount(host)).toBe(5)
})

test('treats a duplicated tab as someone else', async ({
  contexts,
  open,
  toClient
}) => {
  const context = await contexts.chromium()
  const host = await open(context)
  await host.enter('createRoom', 'room', 'Ann')
  // Like duplicating a tab, this copies sessionStorage.
  const opened = context.waitForEvent('page')
  await host.page.evaluate(() => {
    window.open(location.href)
  })
  const copy = await toClient(await opened)
  expect(await copy.enter('joinRoom', 'room', 'Bob')).toBeUndefined()
  await expect.poll(() => getPlayers(host)).toBe('Ann Bob')
  expect(await copy.run(({room}) => room.isHost)).toBe(false)
  expect(await getStatuses(host)).toEqual([])
})

test('only stores a session while the page is hidden', async ({
  contexts,
  open
}) => {
  const host = await open(await contexts.chromium())
  await setVisibility(host, 'hidden')
  await host.enter('createRoom', 'room', 'Ann')
  // Let in while already hidden, such as in a background tab.
  expect(await getStoredKeys(host)).toEqual(['tinyroom:e2e-room'])
  await setVisibility(host, 'visible')
  expect(await getStoredKeys(host)).toEqual([])
  await setVisibility(host, 'hidden')
  expect(await getStoredKeys(host)).toEqual(['tinyroom:e2e-room'])
  await host.run(({room}) => room.leave())
  expect(await getStoredKeys(host)).toEqual([])
  // No longer listening.
  await setVisibility(host, 'hidden')
  expect(await getStoredKeys(host)).toEqual([])
})

test('returns to a room after the page was discarded', async ({
  contexts,
  open
}) => {
  const host = await open(await contexts.chromium())
  const client = await open(await contexts.chromium())
  await host.enter('createRoom', 'room', 'Ann')
  await client.enter('joinRoom', 'room', 'Bob')
  await client.run(({room}) => room.send('add', 5))
  await expect.poll(() => getCount(host)).toBe(5)
  const ids = [await getPlayerId(host), await getPlayerId(client)]

  for (const {page, enter} of [client, host]) {
    await setVisibility({page}, 'hidden')
    // Nothing is saved on the way out.
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {}
    })
    await page.reload()
    expect(await enter('joinRoom', 'room', 'Dan')).toBeUndefined()
  }

  await expect.poll(() => getPlayers(host)).toBe('Ann Bob')
  await expect.poll(() => getPlayers(client)).toBe('Ann Bob')
  expect(await getCount(host)).toBe(5)
  expect([await getPlayerId(host), await getPlayerId(client)]).toEqual(ids)
})

test('ticks where workers are forbidden', async ({contexts, open}) => {
  const host = await open(await contexts.chromium())
  await host.page.evaluate(() => {
    const policy = document.createElement('meta')
    policy.httpEquiv = 'content-security-policy'
    policy.content = "worker-src 'none'"
    document.head.append(policy)
  })
  expect(await host.enter('createRoom', 'room', 'Ann')).toBeUndefined()
  await expect
    .poll(() => host.run(({room}) => room.state.ticks))
    .toBeGreaterThan(5)
})

test('can be hosted by Node', async ({contexts, open, signaling}) => {
  const library = (await import(
    new URL('../../dist/index.js', import.meta.url).href
  )) as Library
  const {game} = await import('./game.js')
  const host = await library.createRoom(game, {
    data: 'Node',
    server: signaling.url,
    rtcConfig: {iceServers: []},
    rtcPolyfill: RTCPeerConnection
  })

  try {
    expect(host.id).toMatch(/^[A-Z2-9]{5}$/)
    const client = await open(await contexts.chromium())
    const typed = host.id.toLowerCase()
    expect(await client.enter('joinRoom', typed, 'Bob')).toBeUndefined()
    await client.run(({room}) => room.send('add', 1))
    await expect.poll(() => host.state.count).toBe(1)
    await expect.poll(() => getPlayers(client)).toBe('Bob Node')
  } finally {
    host.leave()
  }
})

test('resumes a Node host from its own storage', async ({
  contexts,
  open,
  signaling
}) => {
  const library = (await import(
    new URL('../../dist/index.js', import.meta.url).href
  )) as Library
  const {game} = await import('./game.js')
  const items = new Map<string, string>()
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key)
  }
  const options = {
    server: signaling.url,
    rtcConfig: {iceServers: []},
    rtcPolyfill: RTCPeerConnection
  }
  const first = await library.createRoom(game, {
    ...options,
    id: 'room',
    data: 'Node',
    storage
  })
  const client = await open(await contexts.chromium())
  await client.enter('joinRoom', 'room', 'Bob')
  await client.run(({room}) => room.send('add', 5))
  await expect
    .poll(() => [...items.values()].some(item => item.includes('"count":5')))
    .toBe(true)

  // What a crash leaves behind. Leaving properly removes it.
  const left = new Map(items)
  first.leave()
  expect(items.size).toBe(0)
  left.forEach((value, key) => items.set(key, value))

  // The same as for the first start, when there is no such room yet.
  const second = await library
    .joinRoom(game, 'room', {...options, data: 'Node', storage})
    .catch(error => {
      if ((error as {code?: string}).code === 'not-found') {
        return library.createRoom(game, {
          ...options,
          id: 'room',
          data: 'Node',
          storage
        })
      }

      throw error
    })

  try {
    expect(second.isHost).toBe(true)
    expect(second.playerId).toBe(first.playerId)
    expect(second.state.count).toBe(5)
  } finally {
    second.leave()
  }
})

test('a Node host takes back its ID while the server still holds the old socket', async ({
  contexts,
  open,
  signaling
}) => {
  const library = (await import(
    new URL('../../dist/index.js', import.meta.url).href
  )) as Library
  const {game} = await import('./game.js')
  const proxy = await startProxy(signaling.port)
  const items = new Map<string, string>()
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key)
  }
  const options = {rtcConfig: {iceServers: []}, rtcPolyfill: RTCPeerConnection}

  try {
    const first = await library.createRoom(game, {
      ...options,
      server: proxy.url,
      id: 'room',
      data: 'Node',
      storage
    })
    const client = await open(await contexts.chromium())
    await client.enter('joinRoom', 'room', 'Bob')
    await client.run(({room}) => room.send('add', 5))
    // Bob leaves, as the room holds only two players, and his place would block Cat.
    await client.run(({room}) => room.leave())
    await expect
      .poll(() =>
        [...items.values()].some(item => {
          const {snapshot} = JSON.parse(item)
          return snapshot?.state.count === 5 && snapshot.seats.length === 1
        })
      )
      .toBe(true)

    // The host's network drops, but the server still holds its socket. Leaving
    // stops the first host from retrying, and removes the storage, so keep a copy.
    proxy.cutClients()
    const kept = new Map(items)
    first.leave()
    kept.forEach((value, key) => items.set(key, value))

    const second = await library.joinRoom(game, 'room', {
      ...options,
      server: signaling.url,
      data: 'Node',
      storage
    })

    try {
      expect(second.isHost).toBe(true)
      expect(second.state.count).toBe(5)
      const newcomer = await open(await contexts.chromium())
      expect(await newcomer.enter('joinRoom', 'room', 'Cat')).toBeUndefined()
      await expect.poll(() => getPlayers(newcomer)).toBe('Cat Node')
    } finally {
      second.leave()
    }
  } finally {
    await proxy.close()
  }
})
