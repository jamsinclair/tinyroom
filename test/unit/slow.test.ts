import assert from 'node:assert/strict'
import {suite, test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {startHost, type AnyDefinition} from '../../src/host.ts'
import {createLocalLinks, type Link} from '../../src/link.ts'
import {enterRoom} from '../../src/room.ts'

type State = {count: number; steady: string}

/** Delivers one message at a time, and keeps the others waiting. */
const throttle = (link: Link, messageMs: number) => {
  const traffic = {waiting: 0, mostWaiting: 0}
  let sending = Promise.resolve()

  return {
    traffic,
    link: {
      ...link,
      send: async (...args) => {
        traffic.waiting++
        traffic.mostWaiting = Math.max(traffic.mostWaiting, traffic.waiting)
        sending = sending.then(async () => {
          await wait(messageMs)
          traffic.waiting--
          await link.send(...args)
        })
        await sending
      }
    } satisfies Link
  }
}

// They mostly wait, so they can do that at the same time.
void suite('slow players', {concurrency: true}, () => {
  for (const hasView of [false, true]) {
    test(`skips updates for slow players ${hasView ? 'with' : 'without'} a view`, async context => {
      let isCounting = true
      let finish = (): void => {}
      const definition: AnyDefinition = {
        name: 'test',
        state: (): State => ({count: 0, steady: 'yes'}),
        ...(hasView && {view: state => ({...(state as State)})}),
        onTick: room => {
          const state = room.state as State

          if (isCounting) {
            state.count++
          }

          finish = () => {
            isCounting = false
            state.count++
            room.broadcast('done', state.count)
          }
        }
      }
      const host = startHost(definition, 'room')
      context.after(() => host.close())

      const join = async (messageMs: number) => {
        const [hostLink, link] = createLocalLinks()
        const throttled = throttle(hostLink, messageMs)
        host.admit(messageMs ? throttled.link : hostLink, false)
        const room = await enterRoom({
          id: 'room',
          isHost: false,
          token: String(messageMs),
          data: null,
          openLink: async () => link,
          onEnd: () => {}
        })
        const counts: number[] = []
        room.onChange(state => counts.push((state as State).count))
        return {room, counts, traffic: throttled.traffic}
      }

      const fast = await join(0)
      const slow = await join(200)
      await wait(3000)
      const heard = new Promise<void>(resolve => {
        slow.room.on('done', count => {
          // Messages never go ahead of the state they are about.
          assert.equal((slow.room.state as State).count, count)
          resolve()
        })
      })
      finish()
      await heard

      assert.ok(
        slow.traffic.mostWaiting <= 15,
        `${slow.traffic.mostWaiting} messages waiting`
      )
      assert.deepEqual(slow.room.state, fast.room.state)
      assert.ok(slow.counts.length < fast.counts.length / 2)
      // Nobody waits for the slow one.
      assert.ok(fast.counts.length > 45, `Only ${fast.counts.length} updates`)
    })
  }

  test('catches up slow players after the state stops changing', async context => {
    const definition: AnyDefinition = {
      name: 'test',
      state: (): State => ({count: 0, steady: 'yes'}),
      onTick: room => {
        const state = room.state as State
        state.count = Math.min(state.count + 1, 30)
      }
    }
    const host = startHost(definition, 'room')
    context.after(() => host.close())
    const [hostLink, link] = createLocalLinks()
    const {link: slowLink, traffic} = throttle(hostLink, 150)
    host.admit(slowLink, false)
    const room = await enterRoom({
      id: 'room',
      isHost: false,
      token: 'slow',
      data: null,
      openLink: async () => link,
      onEnd: () => {}
    })
    const deadline = Date.now() + 10_000

    while ((room.state as State).count < 30) {
      assert.ok(Date.now() < deadline, 'Never caught up')
      await wait(10)
    }

    assert.ok(traffic.mostWaiting <= 15, `${traffic.mostWaiting} waiting`)
  })
})
