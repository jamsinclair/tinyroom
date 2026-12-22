import assert from 'node:assert/strict'
import {test} from 'node:test'
import {setTimeout as wait} from 'node:timers/promises'
import {startHost, type AnyDefinition} from '../../src/host.ts'
import {createLocalLinks, type Link} from '../../src/link.ts'
import {enterRoom} from '../../src/room.ts'

/** Stops delivering messages without a word, like a dead network. */
const breakable = (link: Link, network: {isUp: boolean}): Link => ({
  ...link,
  send: async (...args) => {
    if (network.isUp) {
      await link.send(...args)
    }
  },
  close: () => {
    if (network.isUp) {
      link.close()
    }
  }
})

// Takes as long as it does for real, so it has a file and process to itself.
test('notices when the other side goes quiet, but not when it is idle', async () => {
  const log: string[] = []
  const definition: AnyDefinition = {
    name: 'test',
    state: () => ({}),
    onConnectionChange: (_room, {id, isConnected}) => {
      log.push(`${isConnected ? 'reconnect' : 'drop'} ${id}`)
    }
  }
  const host = startHost(definition, 'room')

  const join = async (token: string, canReturn = true) => {
    const networks: {isUp: boolean}[] = []
    const statuses: string[] = []
    const room = await enterRoom({
      id: 'room',
      isHost: false,
      token,
      data: null,
      openLink: async () => {
        if (networks.length && !canReturn) {
          throw new Error('No network')
        }

        const network = {isUp: true}
        networks.push(network)
        const [hostLink, link] = createLocalLinks()
        host.admit(breakable(hostLink, network), false)
        return breakable(link, network)
      },
      onEnd: () => {}
    })
    room.onStatusChange(status => statuses.push(status))
    return {room, statuses, networks}
  }

  const idle = await join('idle')
  const lost = await join('lost')
  const gone = await join('gone', false)
  lost.networks[0]!.isUp = false
  gone.networks[0]!.isUp = false
  await wait(9000)
  assert.deepEqual([...log, ...lost.statuses, ...gone.statuses], [])
  await wait(7000)
  assert.deepEqual(lost.statuses, ['reconnecting', 'connected'])
  assert.deepEqual(gone.statuses, ['reconnecting'])
  assert.deepEqual(
    log.filter(entry => entry.endsWith(gone.room.playerId)),
    [`drop ${gone.room.playerId}`]
  )
  // If they were back before the host noticed, it has nothing to report.
  const {playerId} = lost.room
  assert.ok(
    ['', `drop ${playerId},reconnect ${playerId}`].includes(
      log.filter(entry => entry.endsWith(playerId)).join()
    ),
    log.join()
  )
  assert.deepEqual(idle.statuses, [])
  idle.room.leave()
  gone.room.leave()
  lost.room.leave()
  host.close()
})
