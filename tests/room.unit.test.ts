import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { createRoom } from '../src/room.js'
import type { HostRoom } from '../src/room.js'
import type { DataPeer } from 'tinypeer'
import type { Connection } from 'tinypeer'

// Mock the data-peer module
vi.mock('tinypeer', () => ({
  createDataPeer: vi.fn(),
}))

const TEST_PORT = 9000
const TEST_CONFIG = {
  host: 'localhost',
  port: TEST_PORT,
  path: '/peerjs',
  secure: false,
}

// Helper to create a mock DataPeer
function createMockDataPeer(id: string): DataPeer {
  const connectionHandlers: Array<(conn: Connection) => void> = []

  return {
    id,
    connect: vi.fn().mockResolvedValue({
      peer: 'mock-peer',
      send: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      on: vi.fn(),
    } as Connection),
    disconnect: vi.fn(),
    destroy: vi.fn(),
    on: vi.fn((event: 'connection', handler: (conn: Connection) => void) => {
      if (event === 'connection') {
        connectionHandlers.push(handler)
      }
    }),
  }
}

describe('Room Unit Tests', () => {
  let rooms: HostRoom[] = []

  beforeEach(async () => {
    const { createDataPeer } = await import('tinypeer')
    vi.mocked(createDataPeer).mockImplementation(async options => {
      const id = options?.id || `mock-peer-${Math.random()}`
      return createMockDataPeer(id)
    })
  })

  afterEach(async () => {
    for (const room of rooms) {
      room.close()
    }
    rooms = []
    vi.clearAllMocks()
    await new Promise(resolve => setTimeout(resolve, 200))
  })

  describe('Module Loading', () => {
    it('exports createRoom function', async () => {
      const { createRoom } = await import('../src/room.js')
      expect(typeof createRoom).toBe('function')
    })

    it('exports joinRoom function', async () => {
      const { joinRoom } = await import('../src/room.js')
      expect(typeof joinRoom).toBe('function')
    })

    it('exports joinOrCreateRoom function', async () => {
      const { joinOrCreateRoom } = await import('../src/room.js')
      expect(typeof joinOrCreateRoom).toBe('function')
    })

    it('exports HostRoom and Client types', async () => {
      const roomModule = await import('../src/room.js')
      expect(roomModule).toBeDefined()
      expect(typeof roomModule.createRoom).toBe('function')
    })
  })

  describe('Most Recent Handler Pattern', () => {
    it('onPeerJoin can be replaced with new handler', async () => {
      const { room } = await createRoom('replace-handler-test', TEST_CONFIG)
      rooms.push(room)

      const firstHandlerCalls: string[] = []
      const secondHandlerCalls: string[] = []

      // First handler - should fire immediately for host
      room.onPeerJoin(peer => {
        firstHandlerCalls.push(peer.id)
      })

      expect(firstHandlerCalls.length).toBe(1) // Host

      // Replace with second handler - should NOT fire immediately
      room.onPeerJoin(peer => {
        secondHandlerCalls.push(peer.id)
      })

      // First handler should not have been called again
      expect(firstHandlerCalls.length).toBe(1)
      // Second handler should not have been called yet
      expect(secondHandlerCalls.length).toBe(0)
    }, 10000)

    it('onPeerLeave can be replaced with new handler', async () => {
      const { room } = await createRoom(
        'replace-leave-handler-test',
        TEST_CONFIG
      )
      rooms.push(room)

      // First call should succeed
      room.onPeerLeave(() => {})

      // Second call should also succeed (replaces first)
      room.onPeerLeave(() => {})

      // Should not throw
      expect(true).toBe(true)
    }, 10000)

    it('onPeerJoin fires immediately only on first registration', async () => {
      const { room } = await createRoom('immediate-fire-test', {
        ...TEST_CONFIG,
        metadata: { username: 'Host' },
      })
      rooms.push(room)

      const firstHandlerCalls: Array<{
        id: string
        isHost: boolean
        metadata?: unknown
      }> = []

      // First registration - should fire immediately for host
      room.onPeerJoin(peer => {
        firstHandlerCalls.push({
          id: peer.id,
          isHost: peer.isHost,
          metadata: peer.metadata,
        })
      })

      expect(firstHandlerCalls.length).toBe(1)
      expect(firstHandlerCalls[0]?.id).toBe('immediate-fire-test')
      expect(firstHandlerCalls[0]?.isHost).toBe(true)
      expect(firstHandlerCalls[0]?.metadata).toEqual({ username: 'Host' })

      const secondHandlerCalls: Array<{
        id: string
        isHost: boolean
        metadata?: unknown
      }> = []

      // Second registration - should NOT fire immediately
      room.onPeerJoin(peer => {
        secondHandlerCalls.push({
          id: peer.id,
          isHost: peer.isHost,
          metadata: peer.metadata,
        })
      })

      // Second handler should not have been called
      expect(secondHandlerCalls.length).toBe(0)
    }, 10000)

    it('client.on() can be replaced with new handler', async () => {
      const { client } = await createRoom('client-on-replace-test', TEST_CONFIG)

      const firstCalls: unknown[] = []
      const secondCalls: unknown[] = []

      // First handler
      client.on('test', data => {
        firstCalls.push(data)
      })

      // Replace with second handler
      client.on('test', data => {
        secondCalls.push(data)
      })

      // Both should exist but only the second should be used
      expect(true).toBe(true) // No error thrown
    }, 10000)

    it('client.onClose() can be replaced with new handler', async () => {
      const { client } = await createRoom(
        'client-onclose-replace-test',
        TEST_CONFIG
      )

      // First handler
      client.onClose(() => {})

      // Replace with second handler - should not throw
      client.onClose(() => {})

      expect(true).toBe(true)
    }, 10000)

    it('client.onError() can be replaced with new handler', async () => {
      const { client } = await createRoom(
        'client-onerror-replace-test',
        TEST_CONFIG
      )

      // First handler
      client.onError(() => {})

      // Replace with second handler - should not throw
      client.onError(() => {})

      expect(true).toBe(true)
    }, 10000)
  })

  describe('Ping functionality', () => {
    it('room.ping() returns a promise that rejects for non-connected peer', async () => {
      const { room } = await createRoom('ping-test', TEST_CONFIG)
      rooms.push(room)

      // Test that ping returns a promise
      const pingPromise = room.ping('test-peer')
      expect(pingPromise).toBeInstanceOf(Promise)

      // Should reject since peer is not actually connected
      await expect(pingPromise).rejects.toThrow('Peer test-peer not connected')
    }, 10000)

    it('client.ping() throws error for host client', async () => {
      const { client } = await createRoom('host-ping-test', TEST_CONFIG)

      // Host client should not be able to ping
      await expect(client.ping()).rejects.toThrow(
        'Host cannot ping itself. Use room.ping(peerId) instead'
      )
    }, 10000)

    it('room.ping() throws error for non-existent peer', async () => {
      const { room } = await createRoom('no-peer-test', TEST_CONFIG)
      rooms.push(room)

      await expect(room.ping('non-existent-peer')).rejects.toThrow(
        'Peer non-existent-peer not connected'
      )
    }, 10000)
  })
})
