import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import type {Player} from '../../src/definition.ts'
import {startHost, type AnyDefinition} from '../../src/host.ts'
import {createLocalLinks, kinds, pingIntervalMs, post} from '../../src/link.ts'

// Takes as long as it does for real, so it has a file and process to itself.
test('measures replies that take longer than the time between pings', async () => {
  let player: Player | undefined
  const definition: AnyDefinition = {
    name: 'test',
    state: () => ({}),
    onJoin: (_room, joined) => {
      player = joined
    }
  }
  const host = startHost(definition, 'room')
  const [hostLink, link] = createLocalLinks()
  const replyDelayMs = pingIntervalMs + 1000
  const shownPings: number[] = []
  let pings = 0

  link.onMessage(async (message: unknown) => {
    const [kind, shown] = message as [number, number]

    if (kind === kinds.ping) {
      pings++
      shownPings.push(shown)
      await wait(replyDelayMs)
      post(link, [kinds.ping])
    }
  })
  host.admit(hostLink, false)
  post(link, [kinds.hello, 'token', null, ''])

  const waitForPings = async (count: number) => {
    while (pings < count) {
      await wait(5)
    }
  }

  await waitForPings(1)
  assert.ok(player!.ping < 500, `Just sent, but ${player!.ping}`)
  await waitForPings(2)
  // Nothing came back yet, which says something as well.
  assert.ok(player!.ping >= pingIntervalMs - 100, `Waiting: ${player!.ping}`)
  await waitForPings(3)
  assert.ok(player!.ping >= replyDelayMs - 100, `Replied: ${player!.ping}`)
  assert.ok(shownPings[2]! >= replyDelayMs - 100, `Shown: ${shownPings[2]}`)

  link.close()
  await wait(50)
  const {ping} = player!
  await wait(50)
  assert.equal(player!.ping, ping, 'Does not grow while disconnected')
  host.close()
})
