import { describe, it, expect, afterEach } from 'vitest'
import { createRoom, joinRoom, joinOrCreateRoom } from '../src/room.js'
import type { HostRoom, Client } from '../src/room.js'

const TEST_PORT = 9000
const TEST_CONFIG = {
  host: 'localhost',
  port: TEST_PORT,
  path: '/peerjs',
  secure: false,
}

describe('Room Integration Tests', () => {
  let rooms: HostRoom[] = []
  let clients: Client[] = []

  afterEach(async () => {
    for (const room of rooms) {
      await room.close()
    }
    for (const client of clients) {
      client.leave()
    }
    rooms = []
    clients = []
    // Give peer server time to fully clean up
    await new Promise(resolve => setTimeout(resolve, 500))
  })

  describe('Basic Room Creation', () => {
    it('host can create room and gets both room and client objects', async () => {
      const { room, client } = await createRoom('test-room-1', TEST_CONFIG)
      rooms.push(room)

      expect(room.id).toBe('test-room-1')
      expect(client.id).toBe('test-room-1')
      expect(room.peers.size).toBe(1) // Host appears in their own peers map
      expect(room.peers.get('test-room-1')).toBeDefined()
    }, 10000)

    it('host appears in their own peers map', async () => {
      const { room } = await createRoom('test-room-metadata', {
        ...TEST_CONFIG,
        metadata: { username: 'Alice', role: 'host' },
      })
      rooms.push(room)

      const hostPeer = room.peers.get('test-room-metadata')
      expect(hostPeer).toBeDefined()
      expect(hostPeer?.metadata).toEqual({ username: 'Alice', role: 'host' })
    }, 10000)

    it('onPeerJoin fires retroactively for host when handler is registered', async () => {
      const { room } = await createRoom('retroactive-test-room', {
        ...TEST_CONFIG,
        metadata: { username: 'Host', role: 'host' },
      })
      rooms.push(room)

      const joinedPeers: Array<{ id: string; metadata?: unknown }> = []

      // Register handler AFTER room is created
      // It should fire immediately for the host
      room.onPeerJoin(peer => {
        joinedPeers.push({ id: peer.id, metadata: peer.metadata })
      })

      // Should have immediately fired for host
      expect(joinedPeers.length).toBe(1)
      expect(joinedPeers[0]?.id).toBe('retroactive-test-room')
      expect(joinedPeers[0]?.metadata).toEqual({
        username: 'Host',
        role: 'host',
      })
    }, 10000)

    it('onPeerJoin fires for both host and new peers', async () => {
      const { room } = await createRoom('both-peers-test', {
        ...TEST_CONFIG,
        metadata: { username: 'Host' },
      })
      rooms.push(room)

      const joinedPeers: Array<{ id: string; metadata?: unknown }> = []

      // Register handler - should fire for host immediately
      room.onPeerJoin(peer => {
        joinedPeers.push({ id: peer.id, metadata: peer.metadata })
      })

      expect(joinedPeers.length).toBe(1) // Host

      // Now add a client
      const peerJoinPromise = new Promise<void>(resolve => {
        setTimeout(() => {
          if (joinedPeers.length === 2) resolve()
        }, 200)
      })

      const client = await joinRoom('both-peers-test', {
        ...TEST_CONFIG,
        metadata: { username: 'Client' },
      })
      clients.push(client)

      await peerJoinPromise

      // Should now have both host and client
      expect(joinedPeers.length).toBe(2)
      expect(joinedPeers[1]?.metadata).toEqual({ username: 'Client' })
    }, 10000)
  })

  describe('Basic Join', () => {
    it('client can join existing room', async () => {
      const { room } = await createRoom('join-test-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('join-test-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      expect(room.peers.size).toBe(2) // Host + client
      expect(client.id).toBeDefined()
    }, 10000)

    it("host's onPeerJoin fires with correct peer data", async () => {
      const { room } = await createRoom('join-callback-room', TEST_CONFIG)
      rooms.push(room)

      const joinedPeers: Array<{ id: string; metadata?: unknown }> = []

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(peer => {
          joinedPeers.push({ id: peer.id, metadata: peer.metadata })
          // Skip host (retroactive), resolve on first client
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('join-callback-room', {
        ...TEST_CONFIG,
        metadata: { username: 'Bob' },
      })
      clients.push(client)

      await peerJoinPromise

      expect(joinedPeers.length).toBe(2) // Host + Bob
      expect(joinedPeers[1]?.metadata).toEqual({ username: 'Bob' })
    }, 10000)

    it("client appears in host's peers map", async () => {
      const { room } = await createRoom('peers-map-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          if (++joinCount === 2) resolve() // Skip host, resolve on client
        })
      })

      const client = await joinRoom('peers-map-room', {
        ...TEST_CONFIG,
        metadata: { username: 'Charlie' },
      })
      clients.push(client)

      await peerJoinPromise

      const clientPeer = room.peers.get(client.id)
      expect(clientPeer).toBeDefined()
      expect(clientPeer?.metadata).toEqual({ username: 'Charlie' })
    }, 10000)
  })

  describe('Message Routing', () => {
    it('client sends → host receives in room.on()', async () => {
      const { room } = await createRoom('client-to-host-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('client-to-host-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      const receivedMessages: Array<{ data: unknown; from: string }> = []

      const messagePromise = new Promise<void>(resolve => {
        room.on('move', (data, fromId) => {
          receivedMessages.push({ data, from: fromId })
          resolve()
        })
      })

      await client.send('move', { x: 5, y: 10 })

      await messagePromise

      expect(receivedMessages.length).toBe(1)
      expect(receivedMessages[0]?.data).toEqual({ x: 5, y: 10 })
      expect(receivedMessages[0]?.from).toBe(client.id)
    }, 10000)

    it('host broadcasts → all clients receive in client.on()', async () => {
      const { room } = await createRoom('host-broadcast-room', TEST_CONFIG)
      rooms.push(room)

      const peerJoinPromise = new Promise<void>(resolve => {
        let count = 0
        room.onPeerJoin(() => {
          count++
          // Host (1) + 2 clients = 3 total
          if (count === 3) resolve()
        })
      })

      const [client1, client2] = await Promise.all([
        joinRoom('host-broadcast-room', TEST_CONFIG),
        joinRoom('host-broadcast-room', TEST_CONFIG),
      ])
      clients.push(client1, client2)

      await peerJoinPromise

      const client1Messages: unknown[] = []
      const client2Messages: unknown[] = []

      const messagePromises = [
        new Promise<void>(resolve => {
          client1.on('game-start', data => {
            client1Messages.push(data)
            resolve()
          })
        }),
        new Promise<void>(resolve => {
          client2.on('game-start', data => {
            client2Messages.push(data)
            resolve()
          })
        }),
      ]

      await room.broadcast('game-start', { level: 1 })

      await Promise.all(messagePromises)

      expect(client1Messages.length).toBe(1)
      expect(client2Messages.length).toBe(1)
      expect(client1Messages[0]).toEqual({ level: 1 })
      expect(client2Messages[0]).toEqual({ level: 1 })
    }, 15000)

    it('host sends to specific client → only that client receives', async () => {
      const { room } = await createRoom('targeted-send-room', TEST_CONFIG)
      rooms.push(room)

      const peerJoinPromise = new Promise<void>(resolve => {
        let count = 0
        room.onPeerJoin(() => {
          count++
          // Host (1) + 2 clients = 3 total
          if (count === 3) resolve()
        })
      })

      const [client1, client2] = await Promise.all([
        joinRoom('targeted-send-room', TEST_CONFIG),
        joinRoom('targeted-send-room', TEST_CONFIG),
      ])
      clients.push(client1, client2)

      await peerJoinPromise

      const client1Messages: unknown[] = []
      const client2Messages: unknown[] = []

      const messagePromise = new Promise<void>(resolve => {
        client1.on('private', data => {
          client1Messages.push(data)
          resolve()
        })
      })

      client2.on('private', data => {
        client2Messages.push(data)
      })

      await room.sendToPeer(
        'private',
        { message: 'for client1 only' },
        client1.id
      )

      await messagePromise
      await new Promise(resolve => setTimeout(resolve, 200)) // Wait to ensure client2 doesn't receive

      expect(client1Messages.length).toBe(1)
      expect(client2Messages.length).toBe(0)
      expect(client1Messages[0]).toEqual({ message: 'for client1 only' })
    }, 15000)

    it('host sends to multiple specific clients', async () => {
      const { room } = await createRoom('multi-target-room', TEST_CONFIG)
      rooms.push(room)

      const peerJoinPromise = new Promise<void>(resolve => {
        let count = 0
        room.onPeerJoin(() => {
          count++
          // Host (1) + 3 clients = 4 total
          if (count === 4) resolve()
        })
      })

      const [client1, client2, client3] = await Promise.all([
        joinRoom('multi-target-room', TEST_CONFIG),
        joinRoom('multi-target-room', TEST_CONFIG),
        joinRoom('multi-target-room', TEST_CONFIG),
      ])
      clients.push(client1, client2, client3)

      await peerJoinPromise

      const client1Messages: unknown[] = []
      const client2Messages: unknown[] = []
      const client3Messages: unknown[] = []

      const messagePromises = [
        new Promise<void>(resolve => {
          client1.on('team-message', data => {
            client1Messages.push(data)
            resolve()
          })
        }),
        new Promise<void>(resolve => {
          client2.on('team-message', data => {
            client2Messages.push(data)
            resolve()
          })
        }),
      ]

      client3.on('team-message', data => {
        client3Messages.push(data)
      })

      await room.sendToPeer('team-message', { team: 'red' }, [
        client1.id,
        client2.id,
      ])

      await Promise.all(messagePromises)
      await new Promise(resolve => setTimeout(resolve, 200)) // Wait to ensure client3 doesn't receive

      expect(client1Messages.length).toBe(1)
      expect(client2Messages.length).toBe(1)
      expect(client3Messages.length).toBe(0)
    }, 15000)
  })

  describe('Host as Client', () => {
    it("host's client.send() triggers room.on() handlers", async () => {
      const { room, client: hostClient } = await createRoom(
        'host-as-client-room',
        TEST_CONFIG
      )
      rooms.push(room)

      const receivedMessages: Array<{ data: unknown; from: string }> = []

      const messagePromise = new Promise<void>(resolve => {
        room.on('move', (data, fromId) => {
          receivedMessages.push({ data, from: fromId })
          resolve()
        })
      })

      await hostClient.send('move', { x: 15, y: 20 })

      await messagePromise

      expect(receivedMessages.length).toBe(1)
      expect(receivedMessages[0]?.data).toEqual({ x: 15, y: 20 })
      expect(receivedMessages[0]?.from).toBe(room.id) // From host's own ID
    }, 10000)

    it("host's client.on() receives broadcasts", async () => {
      const { room, client: hostClient } = await createRoom(
        'host-receives-broadcast',
        TEST_CONFIG
      )
      rooms.push(room)

      const hostMessages: unknown[] = []

      const messagePromise = new Promise<void>(resolve => {
        hostClient.on('announcement', data => {
          hostMessages.push(data)
          resolve()
        })
      })

      await room.broadcast('announcement', { text: 'Game starting!' })

      await messagePromise

      expect(hostMessages.length).toBe(1)
      expect(hostMessages[0]).toEqual({ text: 'Game starting!' })
    }, 10000)

    it('host sends as client → relays through room.on() → everyone receives', async () => {
      const { room, client: hostClient } = await createRoom(
        'host-relay-room',
        TEST_CONFIG
      )
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('host-relay-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      // Setup relay: when room receives 'chat', broadcast it
      room.on('chat', (data, fromId) => {
        room.broadcast('chat', {
          ...(data as Record<string, unknown>),
          from: fromId,
        })
      })

      const hostReceived: unknown[] = []
      const clientReceived: unknown[] = []

      const messagePromises = [
        new Promise<void>(resolve => {
          hostClient.on('chat', data => {
            hostReceived.push(data)
            resolve()
          })
        }),
        new Promise<void>(resolve => {
          client.on('chat', data => {
            clientReceived.push(data)
            resolve()
          })
        }),
      ]

      await hostClient.send('chat', { message: 'Hello from host!' })

      await Promise.all(messagePromises)

      expect(hostReceived.length).toBe(1)
      expect(clientReceived.length).toBe(1)
      expect(hostReceived[0]).toMatchObject({ message: 'Hello from host!' })
      expect(clientReceived[0]).toMatchObject({ message: 'Hello from host!' })
    }, 15000)
  })

  describe('Lifecycle', () => {
    it("client leave → host's onPeerLeave fires", async () => {
      const { room } = await createRoom('leave-test-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('leave-test-room', TEST_CONFIG)
      const clientId = client.id

      await peerJoinPromise

      const leftPeerIds: string[] = []

      const peerLeavePromise = new Promise<void>(resolve => {
        room.onPeerLeave(peerId => {
          leftPeerIds.push(peerId)
          resolve()
        })
      })

      client.leave()

      await peerLeavePromise

      expect(leftPeerIds).toContain(clientId)
      expect(room.peers.size).toBe(1) // Only host remains
    }, 10000)

    it('host close → clients receive connection close', async () => {
      const { room } = await createRoom('host-close-room', TEST_CONFIG)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('host-close-room', TEST_CONFIG)

      await peerJoinPromise

      const closeEvents: string[] = []
      const closePromise = new Promise<void>(resolve => {
        client.onClose(reason => {
          closeEvents.push(reason)
          resolve()
        })
      })

      await room.close()

      await closePromise

      // Client should receive 'room closed' event
      expect(closeEvents.length).toBe(1)
      expect(closeEvents[0]).toBe('room closed')
      expect(room.peers.size).toBe(0)
    }, 10000)

    it('host close → all clients receive room closed event', async () => {
      const { room } = await createRoom('multi-client-close-room', TEST_CONFIG)
      rooms.push(room)

      const peerJoinPromise = new Promise<void>(resolve => {
        let count = 0
        room.onPeerJoin(() => {
          count++
          // Host (1) + 3 clients = 4 total
          if (count === 4) resolve()
        })
      })

      const [client1, client2, client3] = await Promise.all([
        joinRoom('multi-client-close-room', TEST_CONFIG),
        joinRoom('multi-client-close-room', TEST_CONFIG),
        joinRoom('multi-client-close-room', TEST_CONFIG),
      ])
      clients.push(client1, client2, client3)

      await peerJoinPromise

      const client1CloseEvents: string[] = []
      const client2CloseEvents: string[] = []
      const client3CloseEvents: string[] = []

      const closePromises = [
        new Promise<void>(resolve => {
          client1.onClose(reason => {
            client1CloseEvents.push(reason)
            resolve()
          })
        }),
        new Promise<void>(resolve => {
          client2.onClose(reason => {
            client2CloseEvents.push(reason)
            resolve()
          })
        }),
        new Promise<void>(resolve => {
          client3.onClose(reason => {
            client3CloseEvents.push(reason)
            resolve()
          })
        }),
      ]

      await room.close()

      await Promise.all(closePromises)

      // All clients should receive 'room closed' event
      expect(client1CloseEvents.length).toBe(1)
      expect(client1CloseEvents[0]).toBe('room closed')
      expect(client2CloseEvents.length).toBe(1)
      expect(client2CloseEvents[0]).toBe('room closed')
      expect(client3CloseEvents.length).toBe(1)
      expect(client3CloseEvents[0]).toBe('room closed')
      expect(room.peers.size).toBe(0)
    }, 15000)

    it('multiple clients can join and leave', async () => {
      const { room } = await createRoom('multi-join-leave-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      let leaveCount = 0

      room.onPeerJoin(() => {
        joinCount++
      })

      room.onPeerLeave(() => {
        leaveCount++
      })

      const [client1, client2, client3] = await Promise.all([
        joinRoom('multi-join-leave-room', TEST_CONFIG),
        joinRoom('multi-join-leave-room', TEST_CONFIG),
        joinRoom('multi-join-leave-room', TEST_CONFIG),
      ])

      // Wait for all joins
      await new Promise(resolve => setTimeout(resolve, 500))

      expect(joinCount).toBe(4) // Host (retroactive) + 3 clients = 4
      expect(room.peers.size).toBe(4) // 3 clients + host

      client1.leave()
      await new Promise(resolve => setTimeout(resolve, 200))

      expect(leaveCount).toBe(1)
      expect(room.peers.size).toBe(3)

      client2.leave()
      client3.leave()
      await new Promise(resolve => setTimeout(resolve, 200))

      expect(leaveCount).toBe(3)
      expect(room.peers.size).toBe(1) // Only host remains
    }, 15000)

    it('host can reject peer in onPeerJoin using peer.close()', async () => {
      const { room } = await createRoom('rejection-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerLeavePromise = new Promise<void>(resolve => {
        room.onPeerLeave(() => {
          resolve()
        })
      })

      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(peer => {
          joinCount++
          // Skip host (retroactive), reject the actual incoming peer
          if (joinCount === 2) {
            peer.close('Room is full')
            resolve()
          }
        })
      })

      const client = await joinRoom('rejection-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise
      // Wait for the peer to actually leave after being rejected
      await peerLeavePromise

      // Host should only have itself in peers
      expect(room.peers.size).toBe(1)
    }, 10000)

    it('host cannot close themselves via peer.close()', async () => {
      const { room } = await createRoom('host-self-close-test', TEST_CONFIG)
      rooms.push(room)

      // When onPeerJoin fires, the first peer is the host
      room.onPeerJoin(peer => {
        if (peer.isHost) {
          // Attempting to close the host should throw an error
          expect(() => {
            peer.close('Trying to close host')
          }).toThrow(
            'Host cannot close themselves. Use room.close() to close the room.'
          )
        }
      })

      // The test passes if the handler runs without the close succeeding
      expect(room.peers.size).toBe(1)
    }, 10000)
  })

  describe('Join or Create', () => {
    it('first caller becomes host', async () => {
      const result = await joinOrCreateRoom('auto-room-1', TEST_CONFIG)

      expect(result.room).toBeDefined()
      expect(result.client).toBeDefined()
      expect(result.room?.id).toBe('auto-room-1')
      expect(result.client.id).toBe('auto-room-1')

      if (result.room) {
        rooms.push(result.room)
      }

      // Give peer server time to register the room properly
      await new Promise(resolve => setTimeout(resolve, 200))
    }, 10000)

    it('second caller becomes client', async () => {
      const firstResult = await joinOrCreateRoom('auto-room-2', TEST_CONFIG)

      expect(firstResult.room).toBeDefined()
      rooms.push(firstResult.room!)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        firstResult.room!.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const secondResult = await joinOrCreateRoom('auto-room-2', TEST_CONFIG)

      expect(secondResult.room).toBeUndefined()
      expect(secondResult.client).toBeDefined()
      clients.push(secondResult.client)

      await peerJoinPromise

      expect(firstResult.room!.peers.size).toBe(2) // Host + client
    }, 15000)

    it('both can send and receive messages', async () => {
      const hostResult = await joinOrCreateRoom('auto-room-3', TEST_CONFIG)
      rooms.push(hostResult.room!)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        hostResult.room!.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      // Setup relay on host
      hostResult.room!.on('ping', (data, fromId) => {
        hostResult.room!.broadcast('pong', {
          ...(data as Record<string, unknown>),
          from: fromId,
        })
      })

      const clientResult = await joinOrCreateRoom('auto-room-3', TEST_CONFIG)
      clients.push(clientResult.client)

      await peerJoinPromise

      const receivedMessages: unknown[] = []

      const messagePromise = new Promise<void>(resolve => {
        clientResult.client.on('pong', data => {
          receivedMessages.push(data)
          resolve()
        })
      })

      await clientResult.client.send('ping', { message: 'test' })

      await messagePromise

      expect(receivedMessages.length).toBe(1)
      expect(receivedMessages[0]).toMatchObject({ message: 'test' })
    }, 15000)
  })

  describe('Event Handlers', () => {
    it('most recent handler wins when replacing handlers', async () => {
      const { room } = await createRoom('handler-replace-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('handler-replace-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      const handler1Calls: unknown[] = []
      const handler2Calls: unknown[] = []

      // Register first handler
      client.on('replace-test', data => {
        handler1Calls.push(data)
      })

      // Replace with second handler
      client.on('replace-test', data => {
        handler2Calls.push(data)
      })

      const messagePromise = new Promise<void>(resolve => {
        // Wait a bit to ensure message is processed
        setTimeout(resolve, 200)
      })

      await room.sendToPeer('replace-test', { value: 42 }, client.id)

      await messagePromise

      // Only the second (most recent) handler should have been called
      expect(handler1Calls.length).toBe(0)
      expect(handler2Calls.length).toBe(1)
      expect(handler2Calls[0]).toEqual({ value: 42 })
    }, 10000)

    it('simulates React re-render scenario with handler replacement', async () => {
      const { room } = await createRoom('react-rerender-room', TEST_CONFIG)
      rooms.push(room)

      const receivedPeers: string[] = []

      // Simulate first render
      room.onPeerJoin(peer => {
        receivedPeers.push(`render1:${peer.id}`)
      })

      // Host should have been added
      expect(receivedPeers.length).toBe(1)
      expect(receivedPeers[0]).toBe('render1:react-rerender-room')

      // Simulate re-render with different dependency
      room.onPeerJoin(peer => {
        receivedPeers.push(`render2:${peer.id}`)
      })

      // Should not have fired again for host
      expect(receivedPeers.length).toBe(1)

      // Now add a new peer - only second handler should fire
      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(peer => {
          receivedPeers.push(`render3:${peer.id}`)
          if (++joinCount === 1) resolve() // Will fire for new client only
        })
      })

      const client = await joinRoom('react-rerender-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      // Should have the host from render1, and new client from render3
      expect(receivedPeers.length).toBe(2)
      expect(receivedPeers[0]).toBe('render1:react-rerender-room')
      expect(receivedPeers[1]).toContain('render3:')
    }, 10000)
  })

  describe('Metadata Support', () => {
    it('broadcast sends data with metadata', async () => {
      const { room } = await createRoom('metadata-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('metadata-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      const receivedData: unknown[] = []

      const messagePromise = new Promise<void>(resolve => {
        client.on('data-event', data => {
          receivedData.push(data)
          resolve()
        })
      })

      const data = { message: 'test', value: 42 }
      const metadata = { timestamp: Date.now(), version: 1 }
      await room.broadcast('data-event', data, metadata)

      await messagePromise

      expect(receivedData.length).toBe(1)
      expect(receivedData[0]).toEqual({ message: 'test', value: 42 })
    }, 10000)

    it('sendToPeer supports metadata', async () => {
      const { room } = await createRoom('metadata-send-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          // First call is retroactive (host), second is actual join
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('metadata-send-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      const receivedData: unknown[] = []

      const messagePromise = new Promise<void>(resolve => {
        client.on('targeted-data', data => {
          receivedData.push(data)
          resolve()
        })
      })

      const data = { action: 'update', count: 5 }
      const metadata = { priority: 'high', sender: 'host' }
      await room.sendToPeer('targeted-data', data, client.id, metadata)

      await messagePromise

      expect(receivedData.length).toBe(1)
      expect(receivedData[0]).toEqual({ action: 'update', count: 5 })
    }, 10000)
  })

  describe('Ping functionality', () => {
    it('host can ping a client and get latency', async () => {
      const { room } = await createRoom('ping-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('ping-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      // Ping the client
      const latency = await room.ping(client.id)

      expect(typeof latency).toBe('number')
      expect(latency).toBeGreaterThanOrEqual(0)
      expect(latency).toBeLessThan(1000) // Should be fast in local tests
    }, 10000)

    it('client can ping host and get latency', async () => {
      const { room } = await createRoom('client-ping-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('client-ping-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      // Client pings the host
      const latency = await client.ping()

      expect(typeof latency).toBe('number')
      expect(latency).toBeGreaterThanOrEqual(0)
      expect(latency).toBeLessThan(1000)
    }, 10000)

    it('host can ping multiple clients', async () => {
      const { room } = await createRoom('multi-ping-room', TEST_CONFIG)
      rooms.push(room)

      const peerJoinPromise = new Promise<void>(resolve => {
        let count = 0
        room.onPeerJoin(() => {
          count++
          if (count === 3) resolve() // Host + 2 clients
        })
      })

      const [client1, client2] = await Promise.all([
        joinRoom('multi-ping-room', TEST_CONFIG),
        joinRoom('multi-ping-room', TEST_CONFIG),
      ])
      clients.push(client1, client2)

      await peerJoinPromise

      // Ping both clients
      const [latency1, latency2] = await Promise.all([
        room.ping(client1.id),
        room.ping(client2.id),
      ])

      expect(typeof latency1).toBe('number')
      expect(typeof latency2).toBe('number')
      expect(latency1).toBeGreaterThanOrEqual(0)
      expect(latency2).toBeGreaterThanOrEqual(0)
    }, 10000)

    it('ping fails for non-existent peer', async () => {
      const { room } = await createRoom('ping-error-room', TEST_CONFIG)
      rooms.push(room)

      await expect(room.ping('non-existent-peer')).rejects.toThrow(
        'Peer non-existent-peer not connected'
      )
    }, 10000)

    it('ping fails for disconnected peer', async () => {
      const { room } = await createRoom('ping-disconnect-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('ping-disconnect-room', TEST_CONFIG)
      const clientId = client.id

      await peerJoinPromise

      // Disconnect the client
      const leavePromise = new Promise<void>(resolve => {
        room.onPeerLeave(() => resolve())
      })

      client.leave()
      await leavePromise

      // Try to ping disconnected client
      await expect(room.ping(clientId)).rejects.toThrow(
        `Peer ${clientId} not connected`
      )
    }, 10000)

    it('host client cannot ping itself', async () => {
      const { client } = await createRoom('host-self-ping-room', TEST_CONFIG)

      await expect(client.ping()).rejects.toThrow(
        'Host cannot ping itself. Use room.ping(peerId) instead'
      )
    }, 10000)

    it('ping remains responsive during message traffic', async () => {
      const { room } = await createRoom('ping-traffic-room', TEST_CONFIG)
      rooms.push(room)

      let joinCount = 0
      const peerJoinPromise = new Promise<void>(resolve => {
        room.onPeerJoin(() => {
          if (++joinCount === 2) resolve()
        })
      })

      const client = await joinRoom('ping-traffic-room', TEST_CONFIG)
      clients.push(client)

      await peerJoinPromise

      // Send some messages concurrently with ping
      const messagePromises = Array.from({ length: 5 }, (_, i) =>
        room.sendToPeer('traffic', { index: i }, client.id)
      )

      const pingPromise = room.ping(client.id)

      const [latency] = await Promise.all([pingPromise, ...messagePromises])

      expect(typeof latency).toBe('number')
      expect(latency).toBeGreaterThanOrEqual(0)
    }, 10000)
  })
})
