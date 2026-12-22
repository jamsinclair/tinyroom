import assert from 'node:assert/strict'
import {test, type TestContext} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {RoomError} from '../../src/error.ts'
import {startHost, type AnyDefinition, type Host} from '../../src/host.ts'
import {createLocalLinks, kinds, type Link} from '../../src/link.ts'
import {enterRoom, type Room} from '../../src/room.ts'
import {
  enterWithSession,
  openSessionStore,
  type Session
} from '../../src/session.ts'

const createStorage = () => {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key)
  }
}

/** A host that has one answer for everyone. */
const answer = (link: Link, reply: unknown): void => {
  link.onMessage(message => {
    if ((message as unknown[])[0] === kinds.hello) {
      void link.send(reply as never)
    }
  })
}

const welcome = [kinds.hello, 'ann', {}]
const saved: Session = {token: 'secret'}

/** A visitor and their storage. Without `admit`, there is no such room. */
const setUp = (context: TestContext, admit?: (link: Link) => void) => {
  const store = openSessionStore('test', createStorage())
  const rooms: Room[] = []
  const visitor = {
    store,
    admit,
    attempts: 0,
    enter: async (session?: Session): Promise<Room> => {
      const room = await enterWithSession(
        {id: 'room', store, saved: session},
        () => undefined,
        options =>
          enterRoom({
            ...options,
            id: 'room',
            isHost: false,
            data: 'Ann',
            openLink: async () => {
              visitor.attempts++

              if (!visitor.admit) {
                throw new RoomError('not-found', 'There is no such room')
              }

              const [hostLink, link] = createLocalLinks()
              visitor.admit(hostLink)
              return link
            }
          })
      )
      rooms.push(room)
      return room
    }
  }
  context.after(() => rooms.forEach(room => room.leave()))
  return visitor
}

const until = async (condition: () => unknown): Promise<void> => {
  const deadline = Date.now() + 5000

  while (!condition()) {
    assert.ok(Date.now() < deadline, `Never happened: ${condition.toString()}`)
    await wait(5)
  }
}

test('resumes as the same player once the host is back', async context => {
  const definition: AnyDefinition = {name: 'test', state: () => ({})}
  const host: Host = startHost(definition, 'room', {
    state: {},
    seats: [{id: 'ann', token: 'secret', isHost: false, isConnected: true}]
  })
  context.after(host.close)
  const visitor = setUp(context)
  const resuming = visitor.enter(saved)
  await until(() => visitor.attempts === 1)
  visitor.admit = link => host.admit(link, false)
  const room = await resuming
  assert.equal(room.playerId, 'ann')
  assert.equal(visitor.attempts, 2)
})

test('joins as someone new when the host does not know us', async context => {
  const joined: unknown[] = []
  const host = startHost(
    {
      name: 'test',
      state: () => ({}),
      onJoin: (_room, _player, data) => {
        joined.push(data)
      }
    },
    'room'
  )
  context.after(host.close)
  const visitor = setUp(context, link => host.admit(link, false))
  const room = await visitor.enter(saved)
  assert.deepEqual(joined, ['Ann'])
  assert.equal(room.playerId, host.getSnapshot().seats[0]!.id)
})

test('keeps the session when it runs out of time', async context => {
  const visitor = setUp(context)
  const startedAt = performance.now()
  await assert.rejects(visitor.enter(saved), {code: 'not-found'})
  const seconds = (performance.now() - startedAt) / 1000
  assert.ok(seconds > 7 && seconds < 11, String(seconds))
  assert.ok(visitor.attempts > 5, String(visitor.attempts))
  assert.deepEqual(visitor.store.take('ROOM'), saved)
  assert.equal(visitor.store.take('room'), undefined)
})

test('makes a single attempt to join, and leaves other sessions alone', async context => {
  const visitor = setUp(context)
  visitor.store.save('room', saved)
  await assert.rejects(visitor.enter(), {code: 'not-found'})
  assert.equal(visitor.attempts, 1)
  assert.deepEqual(visitor.store.take('room'), saved)
})

test('replaces an older session once it is in', async context => {
  const visitor = setUp(context, link => answer(link, welcome))
  visitor.store.save('room', {...saved, snapshot: {state: {}, seats: []}})
  const room = await visitor.enter()
  const session = visitor.store.take('room')
  assert.ok(session)
  assert.notEqual(session.token, saved.token)
  assert.equal(session.snapshot, undefined)
  visitor.store.save('room', session)
  room.leave()
  assert.equal(visitor.store.take('room'), undefined)
})

test('gives up at once when refused', async context => {
  const visitor = setUp(context, link =>
    answer(link, [kinds.bye, 'kicked', 'Not you'])
  )
  visitor.store.save('room', saved)
  await assert.rejects(visitor.enter(saved), {code: 'kicked'})
  assert.equal(visitor.attempts, 1)
  assert.equal(visitor.store.take('room'), undefined)
})

test('stops reconnecting when we leave', async context => {
  let hostLink: Link | undefined
  const visitor = setUp(context, link => {
    hostLink = link
    answer(link, welcome)
  })
  const room = await visitor.enter()
  visitor.admit = undefined
  hostLink!.close()
  await until(() => visitor.attempts === 3)
  assert.equal(room.status, 'reconnecting')
  room.leave()
  assert.equal(room.status, 'closed')
  await wait(600)
  assert.equal(visitor.attempts, 3)
  assert.equal(visitor.store.take('room'), undefined)
})

test('can join again from a status handler', async context => {
  let hostLink: Link | undefined
  const visitor = setUp(context, link => {
    hostLink = link
    answer(link, welcome)
  })
  const old = await visitor.enter()
  let joining: Promise<Room> | undefined
  old.onStatusChange((status, error) => {
    assert.equal(status, 'closed')
    assert.equal(error?.code, 'kicked')
    // Settled already, so this is a fresh start.
    assert.equal(visitor.store.take('room'), undefined)
    joining = visitor.enter()
  })
  void hostLink!.send([kinds.bye, 'kicked', 'Enough'])
  await until(() => joining)
  const room = await joining!
  old.leave()
  await wait(50)
  assert.equal(room.status, 'connected')
  // Kept for the new room, and not forgotten by the old one.
  assert.ok(visitor.store.take('room'))
})
