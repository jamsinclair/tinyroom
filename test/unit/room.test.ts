import assert from 'node:assert/strict'
import {test, type TestContext} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {
  defineRoom,
  type HostRoom,
  type Player,
  type Room
} from '../../src/index.ts'
import {startHost, type AnyDefinition, type Host} from '../../src/host.ts'
import {createLocalLinks, type Link} from '../../src/link.ts'
import {enterRoom} from '../../src/room.ts'

type State = {names: Record<string, string>; count: number; secret?: string}
type Client = Room<State>

/** Rooms without a network: every player uses a local link, as the host does. */
const setUp = (
  context: TestContext,
  options: Partial<Parameters<typeof defineRoom<State>>[0]> = {}
) => {
  const log: string[] = []
  const nameOf = (room: HostRoom<State>, {id}: {id: string}) =>
    room.state.names[id] ?? '?'
  const definition = defineRoom({
    name: 'test',
    sendRate: 100,
    state: (): State => ({names: {}, count: 0}),
    onJoin: (room, player, data: unknown) => {
      room.state.names[player.id] = String(data)
      log.push(`join ${String(data)}`)
    },
    onConnectionChange: (room, player) => {
      log.push(
        `${player.isConnected ? 'reconnect' : 'drop'} ${nameOf(room, player)}`
      )
    },
    onLeave: (room, player) => {
      log.push(`leave ${nameOf(room, player)}`)
      delete room.state.names[player.id]
    },
    ...options
  }) as unknown as AnyDefinition
  const hosts: Host[] = []
  const clients: Client[] = []

  const start = (snapshot?: Parameters<typeof startHost>[2]): Host => {
    const host = startHost(definition, 'room', snapshot)
    hosts.push(host)
    return host
  }

  let current = start()

  const join = async (name: string, token = name) => {
    const links: Link[] = []
    const network = {isUp: true}
    const client = (await enterRoom({
      id: 'room',
      isHost: false,
      token,
      data: name,
      openLink: async () => {
        if (!network.isUp) {
          throw new Error('No network')
        }

        const [hostLink, link] = createLocalLinks()
        links.push(hostLink)
        current.admit(hostLink, false)
        return link
      },
      onEnd: () => {}
    })) as unknown as Client
    clients.push(client)
    const statuses: string[] = []
    client.onStatusChange((status, error) =>
      statuses.push(error ? `${status} ${error.code}` : status)
    )
    return {client, statuses, network, cutOff: () => links.at(-1)!.close()}
  }

  context.after(() => {
    clients.forEach(client => client.leave())
    hosts.forEach(host => host.close())
  })

  return {
    log,
    join,
    get host() {
      return current
    },
    restart: (snapshot: Parameters<typeof startHost>[2]) => {
      current = start(snapshot)
    }
  }
}

const until = async (condition: () => unknown): Promise<void> => {
  const deadline = Date.now() + 5000

  while (!condition()) {
    assert.ok(Date.now() < deadline, `Never happened: ${condition.toString()}`)
    await wait(5)
  }
}

const silenceErrors = (context: TestContext) =>
  context.mock.method(console, 'error', () => {})

test('shares the state with everyone', async context => {
  const {join, log} = setUp(context, {
    messages: {
      add: (room: HostRoom<State>, _player: Player, amount: number) => {
        room.state.count += amount
      }
    } as never
  })
  const {client: ann} = await join('Ann')
  assert.deepEqual(ann.state.names, {[ann.playerId]: 'Ann'})

  const {client: bob} = await join('Bob')
  assert.deepEqual(Object.values(bob.state.names), ['Ann', 'Bob'])
  await until(() => Object.keys(ann.state.names).length === 2)

  const changes: number[][] = []
  const {names} = ann.state
  ann.onChange((state, previous) => changes.push([previous.count, state.count]))
  bob.send('add', 2)
  bob.send('add', 3)
  await until(() => ann.state.count === 5 && bob.state.count === 5)
  assert.deepEqual([changes[0]![0], changes.at(-1)![1]], [0, 5])
  assert.equal(ann.state.names, names)
  assert.deepEqual(log, ['join Ann', 'join Bob'])
})

test('sends messages after the changes made with them', async context => {
  const {join} = setUp(context, {
    messages: {
      go: (room: HostRoom<State>, player: Player) => {
        const data = {step: 1}
        room.broadcast('went', data)
        data.step = 2
        room.broadcast('went', data, {except: player})
        player.send('bytes', new Uint8Array([1, 2]))
        room.state.count = 1
      }
    } as never
  })
  const {client: ann} = await join('Ann')
  const {client: bob} = await join('Bob')
  const received: unknown[] = []
  ann.on('went', data => received.push(['Ann', data, ann.state.count]))
  bob.on('went', data => received.push(['Bob', data, bob.state.count]))
  ann.on('bytes', data => received.push(data))
  ann.send('go')
  await until(() => received.length === 4)
  assert.deepEqual(
    received.filter(item => Array.isArray(item) && item[0] === 'Ann'),
    [['Ann', {step: 1}, 1]]
  )
  assert.deepEqual(
    received.filter(item => Array.isArray(item) && item[0] === 'Bob'),
    [
      ['Bob', {step: 1}, 1],
      ['Bob', {step: 2}, 1]
    ]
  )
  assert.deepEqual(
    received.find(item => item instanceof Uint8Array),
    new Uint8Array([1, 2])
  )
})

test('greets new players with messages from onJoin', async context => {
  const {join} = setUp(context, {
    onJoin: (_room, player) => player.send('welcome', 'hi')
  })
  const {client} = await join('Ann')
  const received: unknown[] = []
  client.on('welcome', data => received.push(data))
  await until(() => received.length)
  assert.deepEqual(received, ['hi'])
})

test('hides what a view leaves out', async context => {
  const {join, host} = setUp(context, {
    view: ((state: State, {id}: {id: string}) => ({
      name: state.names[id],
      count: state.count
    })) as never,
    onTick: room => {
      room.state.secret = 'cards'
      room.state.count = 1
    }
  })
  const {client: ann} = await join('Ann')
  const {client: bob} = await join('Bob')
  await until(() => ann.state.count === 1 && bob.state.count === 1)
  assert.deepEqual(ann.state as unknown, {name: 'Ann', count: 1})
  assert.deepEqual(bob.state as unknown, {name: 'Bob', count: 1})
  assert.equal((host.getSnapshot().state as State).secret, 'cards')
})

test('gives players their place back when they reconnect', async context => {
  const {join, log} = setUp(context)
  const {client, statuses, cutOff} = await join('Ann')
  const {playerId, state} = client
  cutOff()
  await until(() => statuses.length === 2)
  assert.deepEqual(statuses, ['reconnecting', 'connected'])
  assert.deepEqual(log, ['join Ann', 'drop Ann', 'reconnect Ann'])
  assert.equal(client.playerId, playerId)
  assert.equal(client.state, state)
})

test('gives the place of players who stay away to others', async context => {
  const {join, log} = setUp(context, {reconnectMs: 50, maxPlayers: 2})
  const {statuses, network, cutOff} = await join('Ann')
  const {client: bob} = await join('Bob')
  network.isUp = false
  cutOff()
  await until(() => log.includes('leave Ann'))
  await until(() => Object.keys(bob.state.names).length === 1)
  await join('Cat')

  // Only the host can tell that it is over.
  await wait(500)
  assert.deepEqual(statuses, ['reconnecting'])
  network.isUp = true
  await until(() => statuses.length === 2)
  assert.deepEqual(statuses, ['reconnecting', 'closed expired'])
  assert.ok(!log.includes('reconnect Ann'))
})

test('reconnects however long the host was away', async context => {
  const reconnectMs = 1000
  const room = setUp(context, {reconnectMs})
  const {client, statuses, network, cutOff} = await room.join('Ann')
  const {playerId} = client
  const snapshot = structuredClone(room.host.getSnapshot())
  network.isUp = false
  cutOff()
  await wait(reconnectMs + 200)
  assert.deepEqual(statuses, ['reconnecting'])
  room.restart(snapshot)
  network.isUp = true
  await until(() => statuses.length === 2)
  assert.deepEqual(statuses, ['reconnecting', 'connected'])
  assert.equal(client.playerId, playerId)
})

test('moves a place to whoever came with the token last', async context => {
  const {join, host, log} = setUp(context)
  const old = await join('Ann')
  const {client, statuses, cutOff} = await join('Ann')
  assert.equal(client.playerId, old.client.playerId)
  await until(() => old.statuses.length)
  // Longer than it would take to try again.
  await wait(400)
  assert.deepEqual(old.statuses, ['closed expired'])
  assert.deepEqual(statuses, [])
  assert.equal(host.getSnapshot().seats[0]!.isConnected, true)
  assert.deepEqual(log, ['join Ann'])
  cutOff()
  await until(() => statuses.length === 2)
  assert.deepEqual(log, ['join Ann', 'drop Ann', 'reconnect Ann'])
})

test('can kick players as they lose connection or come back', async context => {
  for (const isConnected of [false, true]) {
    const {join, host, log} = setUp(context, {
      onConnectionChange: (_room, player) => {
        if (player.isConnected === isConnected) {
          player.kick()
        }
      }
    })
    const {statuses, cutOff} = await join('Ann')
    cutOff()
    await until(() => statuses.length === 2)
    assert.deepEqual(statuses, [
      'reconnecting',
      isConnected ? 'closed kicked' : 'closed expired'
    ])
    assert.deepEqual(log, ['join Ann', 'leave Ann'])
    assert.deepEqual(host.getSnapshot().seats, [])
  }
})

test('tells leaving apart from losing the connection', async context => {
  const {join, log} = setUp(context)
  const {client, statuses} = await join('Ann')
  client.leave()
  client.leave()
  await until(() => log.length === 2)
  assert.deepEqual(log, ['join Ann', 'leave Ann'])
  assert.deepEqual(statuses, ['closed'])
})

test('refuses players when full, but keeps the seats of lost ones', async context => {
  const {join, log} = setUp(context, {maxPlayers: 1})
  const {cutOff, network, statuses} = await join('Ann')
  await assert.rejects(join('Bob'), {code: 'full'})
  network.isUp = false
  cutOff()
  await until(() => log.includes('drop Ann'))
  await assert.rejects(join('Bob'), {code: 'full'})
  network.isUp = true
  await until(() => statuses.includes('connected'))
})

test('kicks players, before and after they joined', async context => {
  const {join, log} = setUp(context, {
    onJoin: (room, player, data) => {
      room.state.names[player.id] = String(data)

      if (data === 'Eve') {
        player.kick('Not you')
      }
    },
    messages: {
      misbehave: (_room: unknown, player: Player) => player.kick('Enough')
    } as never
  })
  await assert.rejects(join('Eve'), {code: 'kicked', message: 'Not you'})
  assert.deepEqual(log, [])
  const {client, statuses} = await join('Ann')
  client.send('misbehave')
  await until(() => statuses.length)
  assert.deepEqual(statuses, ['closed kicked'])
  assert.deepEqual(log, ['leave Ann'])
})

test('delivers what was queued for a player before kicking them', async context => {
  const {join} = setUp(context, {
    messages: {
      misbehave: (room: HostRoom<State>, player: Player) => {
        room.state.count = 1
        player.send('banned', 'you')
        room.broadcast('banned', 'all')
        player.kick()
      }
    } as never
  })
  const {client: ann, statuses} = await join('Ann')
  const {client: bob} = await join('Bob')
  const received: unknown[] = []
  const bystander: unknown[] = []
  ann.on('banned', data => received.push([data, ann.state.count, ann.status]))
  bob.on('banned', data => bystander.push(data))
  ann.send('misbehave')
  await until(() => statuses.length && bystander.length)
  await wait(20)
  assert.deepEqual(received, [
    ['you', 1, 'connected'],
    ['all', 1, 'connected']
  ])
  assert.deepEqual(bystander, ['all'])
  assert.deepEqual(statuses, ['closed kicked'])
})

test('keeps messages for players who are still joining during a kick', async context => {
  const {join} = setUp(context, {
    onJoin: (room, player, data) => {
      player.send('welcome', data)
      room.broadcast('joined', data)

      if (data === 'Eve') {
        player.kick()
      } else if (data === 'Bob') {
        const [first] = room.players.values()
        first!.kick()
      }
    }
  })
  const {client: ann} = await join('Ann')
  const joined: unknown[] = []
  ann.on('joined', data => joined.push(data))
  await assert.rejects(join('Eve'), {code: 'kicked'})
  await until(() => joined.includes('Eve'))
  const {client: bob} = await join('Bob')
  const welcomes: unknown[] = []
  bob.on('welcome', data => welcomes.push(data))
  await until(() => welcomes.length && ann.status === 'closed')
  await wait(20)
  assert.deepEqual(welcomes, ['Bob'])
  assert.deepEqual(joined, ['Ann', 'Eve', 'Bob'])
})

test('refuses to send too much at once', async context => {
  const received: number[] = []
  const errors: unknown[] = []
  const limit = 1024 * 1024
  const attempt = (task: () => void) => {
    try {
      task()
    } catch (error) {
      errors.push(error)
    }
  }
  const room = setUp(context, {
    messages: {
      data: (_room: unknown, _player: unknown, data: Uint8Array | string) => {
        received.push(data.length)
      },
      reply: ({broadcast}: HostRoom<State>, player: Player) => {
        attempt(() => player.send('big', new Uint8Array(limit + 1)))
        attempt(() => broadcast('big', 'x'.repeat(limit)))
        player.send('done')
      }
    }
  })
  const {client, statuses} = await room.join('Ann')
  const events: string[] = []
  client.on('big', () => events.push('big'))
  client.on('done', () => events.push('done'))

  client.send('data', new Uint8Array(limit))
  // Counts bytes, not characters. With the quotes, this is just within it.
  client.send('data', 'é'.repeat(limit / 2 - 1))
  attempt(() => client.send('data', new Uint8Array(limit + 1)))
  attempt(() => client.send('data', 'é'.repeat(limit / 2)))
  client.send('reply')
  await until(() => events.length)
  assert.deepEqual(received, [limit, limit / 2 - 1])
  assert.deepEqual(events, ['done'])
  assert.equal(errors.length, 4)
  assert.ok(errors.every(error => error instanceof TypeError))
  assert.deepEqual(statuses, [])
  await assert.rejects(room.join('x'.repeat(limit)), TypeError)
})

test('survives mistakes and bad messages', async context => {
  const errors = silenceErrors(context)
  const {join} = setUp(context, {
    onJoin: (_room, _player, data) => {
      if (data === 'Eve') {
        throw new Error('onJoin')
      }
    },
    messages: {
      fail: () => {
        throw new Error('handler')
      },
      add: (room: HostRoom<State>) => {
        room.state.count++
      }
    } as never
  })
  await assert.rejects(join('Eve'), {code: 'kicked'})
  const {client} = await join('Ann')
  client.send('fail')
  client.send('constructor')
  client.send('__proto__', {})
  client.send('nothing')
  client.send('add')
  await until(() => client.state.count === 1)
  assert.equal(errors.mock.callCount(), 2)
})

test('refuses players when onJoin fails, without onLeave', async context => {
  const errors = silenceErrors(context)
  const {join, host, log} = setUp(context, {
    onJoin: () => {
      throw new Error('onJoin')
    }
  })
  await assert.rejects(join('Eve'), {code: 'kicked'})
  assert.deepEqual(log, [])
  assert.deepEqual(host.getSnapshot().seats, [])
  assert.equal(errors.mock.callCount(), 1)
})

test('removes players when an async onJoin fails', async context => {
  const errors = silenceErrors(context)
  const {join, host, log} = setUp(context, {
    onJoin: async (room, player, data) => {
      room.state.names[player.id] = String(data)
      await wait(20)
      throw new Error('onJoin')
    },
    onLeave: (room, player) => {
      log.push(`leave ${room.state.names[player.id]}`)
      throw new Error('onLeave')
    }
  })
  const {statuses} = await join('Eve')
  await until(() => statuses.length)
  assert.deepEqual(statuses, ['closed kicked'])
  assert.deepEqual(log, ['leave Eve'])
  assert.deepEqual(host.getSnapshot().seats, [])
  assert.deepEqual(
    errors.mock.calls.map(({arguments: [error]}) => (error as Error).message),
    ['onJoin', 'onLeave']
  )
})

/** Fails for whoever is named in the secret. */
const fragileView = ((state: State, {id}: {id: string}) => {
  if (state.names[id] === state.secret) {
    throw new Error('view')
  }

  return {count: state.count}
}) as never

test('refuses new players without a view', async context => {
  silenceErrors(context)
  const {join, host, log} = setUp(context, {
    state: () => ({names: {}, count: 0, secret: 'Eve'}),
    view: fragileView
  })
  await assert.rejects(join('Eve'), {code: 'kicked'})
  assert.deepEqual(log, ['join Eve', 'leave Eve'])
  assert.deepEqual(host.getSnapshot().seats, [])
  const {client} = await join('Ann')
  assert.deepEqual(client.state as unknown, {count: 0})
})

test('accepts a view that is null', async context => {
  const {join} = setUp(context, {view: (() => null) as never})
  const {client} = await join('Ann')
  assert.equal(client.state, null)
})

test('keeps a failing view to the player it is for', async context => {
  silenceErrors(context)
  const {join, host} = setUp(context, {view: fragileView})
  const {client: ann, statuses, cutOff} = await join('Ann')
  const {client: bob} = await join('Bob')
  const state = host.getSnapshot().state as State
  state.secret = 'Ann'
  state.count = 1
  await until(() => bob.state.count === 1)
  assert.equal(ann.state.count, 0)

  // Coming back, they make do with what they had.
  cutOff()
  await until(() => statuses.includes('connected'))
  assert.equal(ann.state.count, 0)
  delete state.secret
  await until(() => ann.state.count === 1)
})

test('lets returning players retry when they have no view yet', async context => {
  silenceErrors(context)
  const room = setUp(context, {view: fragileView})
  const {client, statuses, cutOff} = await room.join('Ann')
  const {playerId} = client
  const snapshot = structuredClone(room.host.getSnapshot())
  const state = snapshot.state as State
  state.secret = 'Ann'
  room.restart(snapshot)
  cutOff()
  await until(() => room.log.includes('reconnect Ann'))
  await wait(50)
  assert.deepEqual(statuses, ['reconnecting'])
  assert.deepEqual(client.state as unknown, {count: 0})
  delete state.secret
  await until(() => statuses.includes('connected'))
  assert.equal(client.playerId, playerId)
})

test('hangs up on strangers', async context => {
  const {host} = setUp(context)

  for (const hello of [null, 'hi', [], [0], [0, 5], [1, 'add']]) {
    const [hostLink, link] = createLocalLinks()
    host.admit(hostLink, false)
    await new Promise<void>(resolve => {
      link.onClose(() => resolve())
      void link.send(hello as never)
    })
  }

  assert.deepEqual(host.getSnapshot().seats, [])
})

test('closes for everyone when the host leaves', async context => {
  const {host, join, log} = setUp(context)
  const {statuses} = await join('Ann')
  host.close()
  await until(() => statuses.length)
  assert.deepEqual(statuses, ['closed closed'])
  assert.deepEqual(log, ['join Ann'])
})

test('carries on from a snapshot', async context => {
  const room = setUp(context)
  const {client, statuses, cutOff} = await room.join('Ann')
  const {playerId} = client
  const snapshot = JSON.parse(
    JSON.stringify(room.host.getSnapshot())
  ) as ReturnType<Host['getSnapshot']>
  room.restart(snapshot)
  cutOff()
  await until(() => statuses.includes('connected'))
  assert.equal(client.playerId, playerId)
  assert.deepEqual(client.state.names, {[playerId]: 'Ann'})
  assert.equal(room.log.filter(entry => entry === 'join Ann').length, 1)
  assert.ok(room.log.includes('reconnect Ann'))
})

test('restores every seat before calling onConnectionChange', async context => {
  const sizes: number[] = []
  const room = setUp(context, {
    onConnectionChange: room => {
      sizes.push(room.players.size)
    }
  })
  await room.join('Ann')
  await room.join('Bob')
  await room.join('Cat')
  room.restart(structuredClone(room.host.getSnapshot()))
  assert.deepEqual(sizes, [3, 3, 3])
})

test('skips restored players who were kicked by an earlier hook', async context => {
  const dropped: string[] = []
  const room = setUp(context, {
    reconnectMs: 50,
    onConnectionChange: (room, player) => {
      dropped.push(room.state.names[player.id]!)
      ;[...room.players.values()][2]?.kick()
    }
  })
  await room.join('Ann')
  await room.join('Bob')
  await room.join('Cat')
  const snapshot = structuredClone(room.host.getSnapshot())
  // One who was connected, and one who was not.
  for (const isConnected of [true, false]) {
    snapshot.seats[2]!.isConnected = isConnected
    dropped.length = room.log.length = 0
    room.restart(structuredClone(snapshot))
    await wait(100)
    assert.deepEqual(dropped, ['Ann', 'Bob'])
    assert.deepEqual(room.log, ['leave Cat', 'leave Ann', 'leave Bob'])
  }
})

test('keeps lost players for good when reconnectMs is Infinity', async context => {
  const {join, host, log} = setUp(context, {reconnectMs: Infinity})
  const {network, cutOff} = await join('Ann')
  network.isUp = false
  cutOff()
  await until(() => log.includes('drop Ann'))
  await wait(50)
  assert.deepEqual(log, ['join Ann', 'drop Ann'])
  assert.equal(host.getSnapshot().seats.length, 1)
})

test('tells players who lost their place that it expired', async context => {
  const room = setUp(context)
  const {statuses, cutOff} = await room.join('Ann')
  room.restart(undefined)
  cutOff()
  await until(() => statuses.length === 2)
  assert.deepEqual(statuses, ['reconnecting', 'closed expired'])
})

test('ticks in fixed steps that keep up with the clock', async context => {
  const steps: number[] = []
  setUp(context, {
    tickRate: 60,
    onTick: (_room, seconds) => {
      steps.push(seconds)
    }
  })
  const startedAt = performance.now()
  await wait(1000)
  const expected = ((performance.now() - startedAt) / 1000) * 60
  assert.ok(Math.abs(steps.length - expected) <= 5, String(steps.length))
  assert.ok(steps.every(seconds => seconds === 1 / 60))
})

test('catches up after a short delay, but not after a long one', async context => {
  let ticks = 0
  setUp(context, {
    tickRate: 100,
    onTick: () => {
      ticks++
    }
  })
  const block = async (ms: number): Promise<number> => {
    const before = ticks
    const end = performance.now() + ms
    while (performance.now() < end) {
      // Nothing else can run.
    }
    await wait(15)
    return ticks - before
  }
  const short = await block(100)
  assert.ok(short >= 10 && short <= 16, String(short))
  const long = await block(1000)
  assert.ok(long >= 25 && long <= 31, String(long))
})

test('still ticks when that is rarer than the longest catch-up', async context => {
  let ticks = 0
  setUp(context, {
    tickRate: 2,
    onTick: () => {
      ticks++
    }
  })
  await wait(1200)
  assert.equal(ticks, 2)
})

test('sends changes less often than it ticks', async context => {
  const {join} = setUp(context, {
    tickRate: 100,
    sendRate: 10,
    onTick: room => {
      room.state.count++
    }
  })
  const {client} = await join('Ann')
  const {count} = client.state
  let changes = 0
  client.onChange(() => changes++)
  await wait(1000)
  assert.ok(changes >= 8 && changes <= 11, String(changes))
  assert.ok(
    client.state.count - count >= 75,
    String(client.state.count - count)
  )
})
