import { describe, it, expect, afterEach } from 'vitest'
import {
  createRoom,
  joinRoom,
  getRecentSession,
} from '../src/reconnect.js'
import type {
  ReconnectableHostRoom,
  ReconnectableClient,
} from '../src/reconnect.js'

const TEST_PORT = 9000
const TEST_CONFIG = {
  host: 'localhost',
  port: TEST_PORT,
  path: '/peerjs',
  secure: false,
}

describe('Basic Reconnection Flow', () => {
  let rooms: ReconnectableHostRoom[] = []
  let clients: ReconnectableClient[] = []

  afterEach(async () => {
    for (const room of rooms) {
      await room.close()
    }
    for (const client of clients) {
      try {
        await client.leave()
      } catch {
        // Ignore errors if already disconnected
      }
    }
    rooms = []
    clients = []
    await new Promise(resolve => setTimeout(resolve, 500))
  })

  it('client successfully reconnects after disconnect', async () => {
    const { room } = await createRoom('reconnect-test-1', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    // Track peer handles
    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        peerJoinCount++

        // Capture the peer handle for the client (not host)
        if (!peer.isHost) {
          peerHandle = peer
        }

        if (peerJoinCount === 2) resolve() // Host + client
      })
    })

    const client = await joinRoom('reconnect-test-1', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    const clientStableId = client.reconnectionState.stableId

    expect(room.peers.size).toBe(2) // Host + client
    expect(peerHandle).not.toBeNull()

    // Track reconnection events
    let disconnectCount = 0
    let reconnectCount = 0
    let reconnectingCount = 0
    let reconnectedCount = 0

    const peerDisconnectedPromise = new Promise<void>(resolve => {
      room.onPeerDisconnected(peerId => {
        disconnectCount++
        expect(peerId).toBe(clientStableId)
        resolve()
      })
    })

    const peerReconnectedPromise = new Promise<void>(resolve => {
      room.onPeerReconnected(peerId => {
        reconnectCount++
        expect(peerId).toBe(clientStableId)
        resolve()
      })
    })

    client.onReconnecting(() => {
      reconnectingCount++
    })

    const clientReconnectedPromise = new Promise<void>(resolve => {
      client.onReconnected(() => {
        reconnectedCount++
        resolve()
      })
    })

    // Simulate disconnect (allow reconnection)
    peerHandle!.close(undefined, true)

    // Wait for disconnect event
    await peerDisconnectedPromise
    expect(disconnectCount).toBe(1)

    // Wait for reconnection to complete
    await Promise.all([peerReconnectedPromise, clientReconnectedPromise])

    expect(reconnectCount).toBe(1)
    expect(reconnectedCount).toBe(1)
    expect(reconnectingCount).toBeGreaterThan(0)

    // Verify stable ID persists (client.id now returns stable ID)
    expect(client.id).toBe(clientStableId)

    // Verify peer is still in room
    expect(room.peers.size).toBe(2)
    expect(room.peers.has(clientStableId)).toBe(true)
  }, 30000)

  it('intentional leave prevents reconnection', async () => {
    const { room } = await createRoom('reconnect-test-2', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 5000,
        maxRetries: 3,
        backoff: 500,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerJoinCount = 0
    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(() => {
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-2', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 5000,
        maxRetries: 3,
        backoff: 500,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    const clientStableId = client.reconnectionState.stableId

    // Track leave event
    const peerLeavePromise = new Promise<{ peerId: string; reason?: string }>(
      resolve => {
        room.onPeerLeave((peerId, reason) => {
          resolve({ peerId, reason })
        })
      }
    )

    // Client leaves intentionally
    await client.leave()

    const leaveEvent = await peerLeavePromise

    expect(leaveEvent.peerId).toBe(clientStableId)
    expect(leaveEvent.reason).toBe('intentional')
    expect(room.peers.size).toBe(1) // Only host remains
  }, 15000)

  it('host kick blocks reconnection', async () => {
    const { room } = await createRoom('reconnect-test-3', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 5000,
        maxRetries: 3,
        backoff: 500,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-3', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 5000,
        maxRetries: 3,
        backoff: 500,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    // Track events
    let reconnectingCalled = false
    client.onReconnecting(() => {
      reconnectingCalled = true
    })

    const peerLeavePromise = new Promise<void>(resolve => {
      room.onPeerLeave(() => {
        resolve()
      })
    })

    // Host kicks client with reason (blocks reconnection)
    peerHandle!.close('You have been kicked')

    await peerLeavePromise

    // Wait a bit to ensure no reconnection attempt
    await new Promise(resolve => setTimeout(resolve, 2000))

    expect(reconnectingCalled).toBe(false)
    expect(room.peers.size).toBe(1) // Only host remains
  }, 15000)

  it('messages work after reconnection', async () => {
    const { room } = await createRoom('reconnect-test-4', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-4', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    const clientStableId = client.reconnectionState.stableId

    // Setup message handlers before disconnect
    const messagesReceived: Array<{ data: unknown; from: string }> = []
    room.on('test-message', (data, fromId) => {
      messagesReceived.push({ data, from: fromId })
    })

    const clientMessagesReceived: unknown[] = []
    client.on('test-response', data => {
      clientMessagesReceived.push(data)
    })

    // Send message before disconnect
    await client.send('test-message', { value: 'before disconnect' })
    await new Promise(resolve => setTimeout(resolve, 100))

    expect(messagesReceived.length).toBe(1)
    expect(messagesReceived[0]?.data).toEqual({ value: 'before disconnect' })
    expect(messagesReceived[0]?.from).toBe(clientStableId)

    // Setup reconnection tracking
    const peerReconnectedPromise = new Promise<void>(resolve => {
      room.onPeerReconnected(() => {
        resolve()
      })
    })

    const clientReconnectedPromise = new Promise<void>(resolve => {
      client.onReconnected(() => {
        resolve()
      })
    })

    // Simulate disconnect
    peerHandle!.close(undefined, true)

    // Wait for reconnection
    await Promise.all([peerReconnectedPromise, clientReconnectedPromise])

    // Send message after reconnection
    await client.send('test-message', { value: 'after reconnect' })
    await new Promise(resolve => setTimeout(resolve, 100))

    expect(messagesReceived.length).toBe(2)
    expect(messagesReceived[1]?.data).toEqual({ value: 'after reconnect' })
    expect(messagesReceived[1]?.from).toBe(clientStableId) // Same stable ID

    // Host sends to client after reconnection
    const clientMessagePromise = new Promise<void>(resolve => {
      setTimeout(() => {
        if (clientMessagesReceived.length > 0) resolve()
      }, 100)
    })

    await room.sendToPeer('test-response', { success: true }, clientStableId)
    await clientMessagePromise

    expect(clientMessagesReceived.length).toBe(1)
    expect(clientMessagesReceived[0]).toEqual({ success: true })
  }, 30000)

  it('grace period timeout triggers onPeerLeave with timeout reason', async () => {
    const { room } = await createRoom('reconnect-test-5', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 2000, // Short timeout for test
        maxRetries: 1,
        backoff: 5000, // Long backoff to prevent reconnection from succeeding
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-5', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 2000,
        maxRetries: 1,
        backoff: 5000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    const clientStableId = client.reconnectionState.stableId

    // Track events
    let disconnectedCalled = false
    room.onPeerDisconnected(() => {
      disconnectedCalled = true
    })

    const peerLeavePromise = new Promise<{ peerId: string; reason?: string }>(
      resolve => {
        room.onPeerLeave((peerId, reason) => {
          resolve({ peerId, reason })
        })
      }
    )

    // Simulate disconnect
    peerHandle!.close(undefined, true)

    // Wait for timeout to expire (backoff is longer than timeout, so reconnection won't happen in time)
    const leaveEvent = await peerLeavePromise

    expect(disconnectedCalled).toBe(true)
    expect(leaveEvent.peerId).toBe(clientStableId)
    expect(leaveEvent.reason).toBe('timeout')
    expect(room.peers.size).toBe(1) // Only host remains
  }, 15000)

  it('onPeerJoin fires for host with isHost=true', async () => {
    const { room } = await createRoom('reconnect-test-6', {
      ...TEST_CONFIG,
      metadata: { username: 'HostUser' },
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    const joinedPeers: Array<{
      id: string
      isHost: boolean
      metadata?: unknown
    }> = []

    room.onPeerJoin(peer => {
      joinedPeers.push({
        id: peer.id,
        isHost: peer.isHost,
        metadata: peer.metadata,
      })
    })

    // Should have fired immediately for host
    expect(joinedPeers.length).toBe(1)
    expect(joinedPeers[0]?.isHost).toBe(true)
    expect(joinedPeers[0]?.metadata).toEqual({ username: 'HostUser' })
  }, 10000)

  it('onPeerReconnected does not trigger onPeerJoin again', async () => {
    const { room } = await createRoom('reconnect-test-7', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        peerJoinCount++
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-7', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    expect(peerJoinCount).toBe(2) // Host + client

    // Setup reconnection tracking
    const peerReconnectedPromise = new Promise<void>(resolve => {
      room.onPeerReconnected(() => {
        resolve()
      })
    })

    const clientReconnectedPromise = new Promise<void>(resolve => {
      client.onReconnected(() => {
        resolve()
      })
    })

    // Simulate disconnect
    peerHandle!.close(undefined, true)

    // Wait for reconnection
    await Promise.all([peerReconnectedPromise, clientReconnectedPromise])

    // peerJoinCount should still be 2 (not 3)
    expect(peerJoinCount).toBe(2)
  }, 30000)

  it('room.close() prevents reconnection for all clients', async () => {
    const { room } = await createRoom('reconnect-test-8', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerJoinCount = 0
    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(() => {
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-8', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    // Track reconnection attempts
    let reconnectingCalled = false
    client.onReconnecting(() => {
      reconnectingCalled = true
    })

    // Close the room
    await room.close()

    // Wait to ensure no reconnection attempt
    await new Promise(resolve => setTimeout(resolve, 2000))

    expect(reconnectingCalled).toBe(false)
  }, 15000)

  it('multiple clients can reconnect simultaneously', async () => {
    const { room } = await createRoom('reconnect-test-9', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    const peerHandles = new Map<
      string,
      { close: (reason?: string, allowReconnect?: boolean) => void }
    >()
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        if (!peer.isHost) {
          peerHandles.set(peer.id, peer)
        }
        if (++peerJoinCount === 3) resolve() // Host + 2 clients
      })
    })

    const [client1, client2] = await Promise.all([
      joinRoom('reconnect-test-9', {
        ...TEST_CONFIG,
        reconnection: {
          timeout: 30000,
          maxRetries: 10,
          backoff: 1000,
          persistAcrossRefresh: false,
        },
      }),
      joinRoom('reconnect-test-9', {
        ...TEST_CONFIG,
        reconnection: {
          timeout: 30000,
          maxRetries: 10,
          backoff: 1000,
          persistAcrossRefresh: false,
        },
      }),
    ])
    clients.push(client1, client2)

    await peerJoinPromise

    const client1StableId = client1.reconnectionState.stableId
    const client2StableId = client2.reconnectionState.stableId

    expect(room.peers.size).toBe(3) // Host + 2 clients

    // Track reconnections
    let reconnectedCount = 0
    const allReconnectedPromise = new Promise<void>(resolve => {
      room.onPeerReconnected(() => {
        reconnectedCount++
        if (reconnectedCount === 2) resolve()
      })
    })

    // Disconnect both clients simultaneously
    const peerHandle1 = peerHandles.get(client1StableId)
    const peerHandle2 = peerHandles.get(client2StableId)

    peerHandle1!.close(undefined, true)
    peerHandle2!.close(undefined, true)

    // Wait for both to reconnect
    await allReconnectedPromise

    expect(reconnectedCount).toBe(2)
    expect(room.peers.size).toBe(3) // All back
    expect(room.peers.has(client1StableId)).toBe(true)
    expect(room.peers.has(client2StableId)).toBe(true)
  }, 30000)

  it('cannot send messages while reconnecting', async () => {
    const { room } = await createRoom('reconnect-test-10', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 2000, // Longer backoff to test during reconnection
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-10', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 2000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    // Wait for reconnection to start
    const reconnectingPromise = new Promise<void>(resolve => {
      client.onReconnecting(() => {
        resolve()
      })
    })

    // Simulate disconnect
    peerHandle!.close(undefined, true)

    await reconnectingPromise

    // Try to send while reconnecting
    let sendError: Error | null = null
    try {
      await client.send('test', { data: 'test' })
    } catch (error) {
      sendError = error as Error
    }

    expect(sendError).not.toBeNull()
    expect(sendError?.message).toBe('Cannot send while reconnecting')

    // Wait for reconnection to complete
    await new Promise<void>(resolve => {
      client.onReconnected(() => {
        resolve()
      })
    })

    // Should be able to send after reconnection
    await expect(client.send('test', { data: 'test' })).resolves.not.toThrow()
  }, 30000)

  it('reconnection fails after max retries', async () => {
    const { room } = await createRoom('reconnect-test-11', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 2, // Only 2 retries
        backoff: 500,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-11', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 2,
        backoff: 500,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    // Track reconnection events
    let reconnectingCount = 0
    client.onReconnecting(() => {
      reconnectingCount++
    })

    const reconnectionFailedPromise = new Promise<void>(resolve => {
      client.onReconnectionFailed(() => {
        resolve()
      })
    })

    // Simulate disconnect
    peerHandle!.close(undefined, true)

    // Close the room AFTER disconnect so client can't reconnect
    await new Promise(resolve => setTimeout(resolve, 100))
    await room.close()

    // Wait for reconnection to fail
    await reconnectionFailedPromise

    expect(reconnectingCount).toBe(2) // Should have tried 2 times
  }, 20000)

  it('stable ID translation works in room.on() after reconnection', async () => {
    const { room } = await createRoom('reconnect-test-12', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (++peerJoinCount === 2) resolve()
      })
    })

    const client = await joinRoom('reconnect-test-12', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    const clientStableId = client.reconnectionState.stableId

    // Track messages with their fromId
    const messagesWithFromId: Array<{ from: string; stableId: string }> = []

    room.on('test-msg', (_data, fromId) => {
      messagesWithFromId.push({
        from: fromId,
        stableId: client.id, // client.id now returns stable ID
      })
    })

    // Send message before reconnection
    await client.send('test-msg', { value: 1 })
    await new Promise(resolve => setTimeout(resolve, 100))

    // Setup reconnection tracking
    const peerReconnectedPromise = new Promise<void>(resolve => {
      room.onPeerReconnected(() => {
        resolve()
      })
    })

    const clientReconnectedPromise = new Promise<void>(resolve => {
      client.onReconnected(() => {
        resolve()
      })
    })

    // Simulate disconnect
    peerHandle!.close(undefined, true)

    // Wait for reconnection
    await Promise.all([peerReconnectedPromise, clientReconnectedPromise])

    // Send message after reconnection
    await client.send('test-msg', { value: 2 })
    await new Promise(resolve => setTimeout(resolve, 100))

    // Both messages should have the same stable ID as fromId
    expect(messagesWithFromId.length).toBe(2)
    expect(messagesWithFromId[0]?.from).toBe(clientStableId)
    expect(messagesWithFromId[1]?.from).toBe(clientStableId)

    // client.id should remain the same (stable ID)
    expect(client.id).toBe(clientStableId)
    expect(messagesWithFromId[0]?.stableId).toBe(clientStableId)
    expect(messagesWithFromId[1]?.stableId).toBe(clientStableId)
  }, 30000)

  it('host appears in peers map with stable ID', async () => {
    const { room } = await createRoom('reconnect-test-13', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)

    const hostStableId = room.reconnectionState.stableId

    // Host should be in the peers map
    expect(room.peers.size).toBe(1)
    expect(room.peers.has(hostStableId)).toBe(true)

    const hostPeer = room.peers.get(hostStableId)
    expect(hostPeer).toBeDefined()
    // Note: Currently the hostPeer.id is the room ID (physical ID), not the stable ID
    // This is because the wrapped peers map stores the original peer object from the base room
    // The map key is the stable ID, but the peer object itself has the room ID
    expect(hostPeer?.id).toBe(room.id)
  }, 10000)

  it('host client does not attempt reconnection when leaving', async () => {
    const { room, client: hostClient } = await createRoom('reconnect-test-14', {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 5000,
        maxRetries: 3,
        backoff: 500,
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room)
    clients.push(hostClient)

    // Track reconnection attempts from host client
    let hostReconnectingCalled = false
    let hostReconnectedCalled = false
    let hostReconnectionFailedCalled = false

    hostClient.onReconnecting(() => {
      hostReconnectingCalled = true
    })

    hostClient.onReconnected(() => {
      hostReconnectedCalled = true
    })

    hostClient.onReconnectionFailed(() => {
      hostReconnectionFailedCalled = true
    })

    // Host calls leave on their client (simulates host disconnect/leave scenario)
    await hostClient.leave()

    // Wait to ensure no reconnection attempts
    await new Promise(resolve => setTimeout(resolve, 2000))

    // Host client should not attempt reconnection
    expect(hostReconnectingCalled).toBe(false)
    expect(hostReconnectedCalled).toBe(false)
    expect(hostReconnectionFailedCalled).toBe(false)
  }, 15000)

  it('host reconnection: client reconnects after host recreates room', async () => {
    const roomId = 'reconnect-test-host-1'

    // Create initial room
    let result = await createRoom(roomId, {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: true, // Important: enable persistence
      },
    })
    let { room } = result
    rooms.push(room)

    const hostStableId = room.reconnectionState.stableId

    let peerHandle: {
      close: (reason?: string, allowReconnect?: boolean) => void
    } | null = null
    let peerJoinCount = 0

    const peerJoinPromise = new Promise<void>(resolve => {
      room.onPeerJoin(peer => {
        peerJoinCount++
        if (!peer.isHost) {
          peerHandle = peer
        }
        if (peerJoinCount === 2) resolve() // Host + client
      })
    })

    // Client joins
    const client = await joinRoom(roomId, {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: false,
      },
    })
    clients.push(client)

    await peerJoinPromise

    const clientStableId = client.reconnectionState.stableId

    expect(room.peers.size).toBe(2) // Host + client
    expect(peerHandle).not.toBeNull()

    // Setup client reconnection tracking BEFORE disconnect
    let clientReconnectedCount = 0
    const clientReconnectedPromise = new Promise<void>(resolve => {
      client.onReconnected(() => {
        clientReconnectedCount++
        resolve()
      })
    })

    // Step 1: Disconnect client (simulating network issue)
    peerHandle!.close(undefined, true)

    // Brief delay to let disconnect propagate
    await new Promise(resolve => setTimeout(resolve, 100))

    // Step 2: Close room but preserve sessionStorage (simulating host crash/refresh)
    await room.close({ preserveHostState: true })

    // Remove from cleanup array since we manually closed it
    rooms = rooms.filter(r => r !== room)

    // Brief delay
    await new Promise(resolve => setTimeout(resolve, 100))

    // Step 3: Recreate room with same ID (simulating host page reload)
    result = await createRoom(roomId, {
      ...TEST_CONFIG,
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: true,
      },
    })
    room = result.room
    rooms.push(room)

    // Host's stable ID should be the same
    expect(room.reconnectionState.stableId).toBe(hostStableId)

    // Room should have restored the client from sessionStorage
    expect(room.peers.size).toBe(2) // Host + restored client

    // Setup handler for peer reconnection on the NEW room
    let peerReconnectCount = 0
    const peerReconnectedPromise = new Promise<void>(resolve => {
      room.onPeerReconnected(peerId => {
        peerReconnectCount++
        expect(peerId).toBe(clientStableId)
        resolve()
      })
    })

    // Also need to setup onPeerJoin to prevent errors
    room.onPeerJoin(() => {
      // Just consume the events
    })

    // Step 4: Client should reconnect to the recreated room
    await Promise.all([peerReconnectedPromise, clientReconnectedPromise])

    expect(peerReconnectCount).toBe(1)
    expect(clientReconnectedCount).toBe(1)

    // Verify stable ID persists
    expect(client.reconnectionState.stableId).toBe(clientStableId)

    // Verify peer is still in room with same stable ID
    expect(room.peers.size).toBe(2)
    expect(room.peers.has(clientStableId)).toBe(true)

    // Test that messages still work
    const messagesReceived: Array<{ data: unknown; from: string }> = []
    room.on('test-message', (data, fromId) => {
      messagesReceived.push({ data, from: fromId })
    })

    await client.send('test-message', { value: 'after host reconnect' })
    await new Promise(resolve => setTimeout(resolve, 100))

    expect(messagesReceived.length).toBe(1)
    expect(messagesReceived[0]?.data).toEqual({ value: 'after host reconnect' })
    expect(messagesReceived[0]?.from).toBe(clientStableId)
  }, 30000)

  it('getRecentSession tracks current room and role when persistAcrossRefresh is enabled', async () => {
    // Initially, no session is tracked
    expect(getRecentSession()).toBeNull()

    // Create room with persistAcrossRefresh: true
    const roomId1 = 'room-tracking-test-1'
    const { room: room1 } = await createRoom(roomId1, {
      ...TEST_CONFIG,
      reconnection: {
        persistAcrossRefresh: true,
      },
    })
    rooms.push(room1)

    // Should track the room and role
    let session = getRecentSession()
    expect(session).not.toBeNull()
    expect(session?.roomId).toBe(roomId1)
    expect(session?.role).toBe('host')

    // Close the room
    await room1.close()
    rooms = rooms.filter(r => r !== room1)

    // Should clear the tracking
    expect(getRecentSession()).toBeNull()

    // Create a new room for client to join
    const roomId2 = 'room-tracking-test-2'
    const { room: room2 } = await createRoom(roomId2, {
      ...TEST_CONFIG,
      reconnection: {
        persistAcrossRefresh: false, // Host doesn't need persistence for this test
      },
    })
    rooms.push(room2)

    room2.onPeerJoin(() => {
      // Just consume the event
    })

    // Join with persistAcrossRefresh: true
    const client = await joinRoom(roomId2, {
      ...TEST_CONFIG,
      reconnection: {
        persistAcrossRefresh: true,
      },
    })
    clients.push(client)

    // Should track the room and role as client
    session = getRecentSession()
    expect(session).not.toBeNull()
    expect(session?.roomId).toBe(roomId2)
    expect(session?.role).toBe('client')

    // Client leaves
    await client.leave()

    // Should clear the tracking
    expect(getRecentSession()).toBeNull()

    // Test that persistAcrossRefresh: false doesn't track
    const roomId3 = 'room-tracking-test-3'
    const { room: room3 } = await createRoom(roomId3, {
      ...TEST_CONFIG,
      reconnection: {
        persistAcrossRefresh: false,
      },
    })
    rooms.push(room3)

    // Should not track the room
    expect(getRecentSession()).toBeNull()
  }, 15000)
})
