import { createDataPeer } from 'tinypeer'
import type { DataPeer } from 'tinypeer'
import type { PeerOptions, Connection } from 'tinypeer'

// Basic peer information
type Peer = {
  id: string
  metadata?: unknown
}

// Internal message envelope sent as metadata
// The actual data is sent as the main payload to support binary data
type RoomMessageEnvelope = {
  _event: string
  _from?: string
  _userMeta?: unknown // User-provided metadata (nested to avoid conflicts)
  _broadcast?: true
  _targets?: string[]
}

// Room management interface (host only)
export type HostRoom = {
  id: string
  peers: Map<string, Peer>
  on(event: string, handler: (data: unknown, fromId: string) => void): void
  broadcast(event: string, data: unknown, metadata?: unknown): Promise<void>
  sendToPeer(
    event: string,
    data: unknown,
    target: string | string[],
    metadata?: unknown
  ): Promise<void>
  ping(peerId: string): Promise<number>
  onPeerJoin(
    handler: (
      peer: Peer & { isHost: boolean; close: (reason?: string) => void }
    ) => void
  ): void
  onPeerLeave(handler: (peerId: string) => void): void
  close(): Promise<void>
}

// Client interface (everyone uses)
export type Client = {
  id: string
  send(event: string, data: unknown, metadata?: unknown): Promise<void>
  on(event: string, handler: (data: unknown, fromId: string) => void): void
  ping(): Promise<number>
  onClose(handler: (reason: string) => void): void
  onError(handler: (error: Error) => void): void
  leave(): void
}

// Factory function options
export type RoomOptions = {
  metadata?: unknown
} & PeerOptions

// Helper to build the HostRoom object
function buildHostRoom(
  peer: DataPeer,
  connections: Map<string, Connection>,
  eventHandlers: Map<string, Array<(data: unknown, from: string) => void>>,
  peers: Map<string, Peer>,
  onHostClientSend: (event: string, data: unknown, metadata?: unknown) => void
): HostRoom {
  // Single handlers for lifecycle events
  let peerJoinHandler:
    | ((
        peer: Peer & { isHost: boolean; close: (reason?: string) => void }
      ) => void)
    | null = null
  let peerLeaveHandler: ((peerId: string) => void) | null = null

  // Ping tracking
  type PendingPing = {
    resolve: (latency: number) => void
    reject: (error: Error) => void
    timeout: ReturnType<typeof setTimeout>
    startTime: number
  }
  const pendingPings = new Map<string, PendingPing>()

  function generatePingId(): string {
    return `ping-${Math.random().toString(36).substring(2, 9)}-${Date.now()}`
  }

  // Listen for incoming connections
  peer.on('connection', (conn: Connection) => {
    connections.set(conn.peer, conn)

    // Add peer to peers map
    const newPeer: Peer = {
      id: conn.peer,
      metadata: conn.metadata,
    }
    peers.set(conn.peer, newPeer)

    // Setup message handler for this connection
    conn.on('data', (data: unknown, metadata?: unknown) => {
      const envelope = metadata as RoomMessageEnvelope | undefined
      if (envelope?._event) {
        // Handle pong responses
        if (envelope._event === '_pong') {
          const { pingId } = data as { pingId: string }
          const pending = pendingPings.get(pingId)
          if (pending) {
            clearTimeout(pending.timeout)
            const latency = Date.now() - pending.startTime
            pending.resolve(latency)
            pendingPings.delete(pingId)
          }
          return
        }

        // Handle ping requests (respond with pong)
        if (envelope._event === '_ping') {
          const { pingId } = data as { pingId: string }
          const pongEnvelope: RoomMessageEnvelope = {
            _event: '_pong',
            _from: peer.id,
          }
          conn.send({ pingId }, pongEnvelope).catch(() => {
            // Ignore send errors
          })
          return
        }

        const handlers = eventHandlers.get(envelope._event) || []
        for (const handler of handlers) {
          handler(data, conn.peer)
        }
      }
    })

    // Setup close handler
    conn.on('close', () => {
      connections.delete(conn.peer)
      peers.delete(conn.peer)

      // Trigger leave handler
      if (peerLeaveHandler) {
        peerLeaveHandler(conn.peer)
      }
    })

    // Trigger join handler
    if (peerJoinHandler) {
      peerJoinHandler({
        ...newPeer,
        isHost: false,
        close: (_reason?: string) => {
          conn.close()
        },
      })
    }
  })

  return {
    id: peer.id,
    peers,
    on(event: string, handler: (data: unknown, fromId: string) => void): void {
      if (!eventHandlers.has(event)) {
        eventHandlers.set(event, [])
      }
      eventHandlers.get(event)!.push(handler)
    },
    async broadcast(
      event: string,
      data: unknown,
      metadata?: unknown
    ): Promise<void> {
      const envelope: RoomMessageEnvelope = {
        _event: event,
        _from: peer.id,
        _userMeta: metadata,
      }

      // Send to all connected clients (data as payload, envelope as metadata)
      const sends = Array.from(connections.values()).map(conn =>
        conn.send(data, envelope)
      )
      await Promise.all(sends)

      // Also trigger host's own client.on() handler if registered
      onHostClientSend(event, data, metadata)
    },
    async sendToPeer(
      event: string,
      data: unknown,
      target: string | string[],
      metadata?: unknown
    ): Promise<void> {
      const envelope: RoomMessageEnvelope = {
        _event: event,
        _from: peer.id,
        _userMeta: metadata,
      }

      const targets = Array.isArray(target) ? target : [target]
      const sends = targets
        .map(peerId => connections.get(peerId))
        .filter((conn): conn is Connection => conn !== undefined)
        .map(conn => conn.send(data, envelope))

      await Promise.all(sends)
    },
    async ping(peerId: string): Promise<number> {
      const conn = connections.get(peerId)
      if (!conn) {
        throw new Error(`Peer ${peerId} not connected`)
      }

      const pingId = generatePingId()
      const envelope: RoomMessageEnvelope = {
        _event: '_ping',
        _from: peer.id,
      }

      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pendingPings.delete(pingId)
          reject(new Error('Ping timeout'))
        }, 5000)

        pendingPings.set(pingId, {
          resolve,
          reject,
          timeout,
          startTime: Date.now(),
        })

        conn.send({ pingId }, envelope).catch(error => {
          clearTimeout(timeout)
          pendingPings.delete(pingId)
          reject(error)
        })
      })
    },
    onPeerJoin(
      handler: (
        peer: Peer & { isHost: boolean; close: (reason?: string) => void }
      ) => void
    ): void {
      if (peerJoinHandler !== null) {
        throw new Error('onPeerJoin can only be called once')
      }
      peerJoinHandler = handler

      // Immediately fire for host only
      const hostPeer = peers.get(peer.id)!
      handler({
        ...hostPeer,
        isHost: true,
        close: (_reason?: string) => {
          throw new Error(
            'Host cannot close themselves. Use room.close() to close the room.'
          )
        },
      })
    },
    onPeerLeave(handler: (peerId: string) => void): void {
      if (peerLeaveHandler !== null) {
        throw new Error('onPeerLeave can only be called once')
      }
      peerLeaveHandler = handler
    },
    async close(): Promise<void> {
      // Send internal close message to all clients first
      const envelope: RoomMessageEnvelope = {
        _event: '___',
        _from: peer.id,
      }

      // Send to all connected clients
      const sends = Array.from(connections.values()).map(conn =>
        conn.send('room closed', envelope)
      )
      await Promise.all(sends)

      // Brief wait to ensure message delivery
      await new Promise(resolve => setTimeout(resolve, 50))

      // Close all connections
      for (const conn of connections.values()) {
        conn.close()
      }
      connections.clear()
      peers.clear()

      // Destroy the peer
      peer.destroy()
    },
  }
}

// Helper to build the Client object
function buildClient(
  peerId: string,
  isHost: boolean,
  hostConnection: Connection | null,
  eventHandlers: Map<string, Array<(data: unknown, from: string) => void>>,
  onSend: (event: string, data: unknown, metadata?: unknown) => Promise<void>
): Client {
  // Single handlers for lifecycle events
  let closeHandler: ((reason: string) => void) | null = null
  let errorHandler: ((error: Error) => void) | null = null

  // Ping tracking
  type PendingPing = {
    resolve: (latency: number) => void
    reject: (error: Error) => void
    timeout: ReturnType<typeof setTimeout>
    startTime: number
  }
  const pendingPings = new Map<string, PendingPing>()

  function generatePingId(): string {
    return `ping-${Math.random().toString(36).substring(2, 9)}-${Date.now()}`
  }

  // Setup message handler for host connection (if client)
  if (!isHost && hostConnection) {
    hostConnection.on('data', (data: unknown, metadata?: unknown) => {
      const envelope = metadata as RoomMessageEnvelope | undefined
      if (envelope?._event) {
        // Handle internal room close event
        if (envelope._event === '___') {
          if (closeHandler) {
            closeHandler('room closed')
          }
          return
        }

        // Handle pong responses
        if (envelope._event === '_pong') {
          const { pingId } = data as { pingId: string }
          const pending = pendingPings.get(pingId)
          if (pending) {
            clearTimeout(pending.timeout)
            const latency = Date.now() - pending.startTime
            pending.resolve(latency)
            pendingPings.delete(pingId)
          }
          return
        }

        // Handle ping requests (respond with pong)
        if (envelope._event === '_ping') {
          const { pingId } = data as { pingId: string }
          const pongEnvelope: RoomMessageEnvelope = {
            _event: '_pong',
            _from: peerId,
          }
          hostConnection.send({ pingId }, pongEnvelope).catch(() => {
            // Ignore send errors
          })
          return
        }

        // Handle regular user events
        const handlers = eventHandlers.get(envelope._event) || []
        for (const handler of handlers) {
          handler(data, envelope._from || hostConnection.peer)
        }
      }
    })

    // Forward connection lifecycle events to dedicated handlers
    hostConnection.on('close', () => {
      if (closeHandler) {
        closeHandler('connection closed')
      }
    })

    hostConnection.on('error', (error: Error) => {
      if (errorHandler) {
        errorHandler(error)
      }
    })
  }

  return {
    id: peerId,
    async send(
      event: string,
      data: unknown,
      metadata?: unknown
    ): Promise<void> {
      if (isHost) {
        // Internal routing for host
        await onSend(event, data, metadata)
      } else {
        // Network send to host
        if (!hostConnection) {
          throw new Error('Not connected to room')
        }
        const envelope: RoomMessageEnvelope = {
          _event: event,
          _broadcast: true,
          _userMeta: metadata,
        }
        await hostConnection.send(data, envelope)
      }
    },
    on(event: string, handler: (data: unknown, fromId: string) => void): void {
      if (!eventHandlers.has(event)) {
        eventHandlers.set(event, [])
      }
      eventHandlers.get(event)!.push(handler)
    },
    async ping(): Promise<number> {
      if (isHost) {
        // Host cannot ping itself
        throw new Error(
          'Host cannot ping itself. Use room.ping(peerId) instead'
        )
      }

      if (!hostConnection) {
        throw new Error('Not connected to room')
      }

      const pingId = generatePingId()
      const envelope: RoomMessageEnvelope = {
        _event: '_ping',
        _from: peerId,
      }

      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pendingPings.delete(pingId)
          reject(new Error('Ping timeout'))
        }, 5000)

        pendingPings.set(pingId, {
          resolve,
          reject,
          timeout,
          startTime: Date.now(),
        })

        hostConnection!.send({ pingId }, envelope).catch(error => {
          clearTimeout(timeout)
          pendingPings.delete(pingId)
          reject(error)
        })
      })
    },
    onClose(handler: (reason: string) => void): void {
      if (closeHandler !== null) {
        throw new Error('onClose can only be called once')
      }
      closeHandler = handler
    },
    onError(handler: (error: Error) => void): void {
      if (errorHandler !== null) {
        throw new Error('onError can only be called once')
      }
      errorHandler = handler
    },
    leave(): void {
      if (hostConnection) {
        hostConnection.close()
      }
    },
  }
}

// Create a new room with the caller as host
export async function createRoom(
  roomId: string,
  options?: RoomOptions
): Promise<{ room: HostRoom; client: Client }> {
  // Create TinyPeer with roomId as the peer ID
  const peer = await createDataPeer({ ...options, id: roomId })

  // Shared data structures
  const connections = new Map<string, Connection>()
  const roomEventHandlers = new Map<
    string,
    Array<(data: unknown, from: string) => void>
  >()
  const clientEventHandlers = new Map<
    string,
    Array<(data: unknown, from: string) => void>
  >()
  const peers = new Map<string, Peer>()

  // Add host to their own peers map
  peers.set(peer.id, {
    id: peer.id,
    metadata: options?.metadata,
  })

  // Callback for when host's client sends a message
  const onHostClientSend = (
    event: string,
    data: unknown,
    _metadata?: unknown
  ) => {
    // Trigger room.on() handlers
    const handlers = roomEventHandlers.get(event) || []
    for (const handler of handlers) {
      handler(data, peer.id)
    }
  }

  // Callback for when room broadcasts (to trigger host's client.on())
  const onRoomBroadcast = (
    event: string,
    data: unknown,
    _metadata?: unknown
  ) => {
    const handlers = clientEventHandlers.get(event) || []
    for (const handler of handlers) {
      handler(data, peer.id)
    }
  }

  // Build room and client
  const room = buildHostRoom(
    peer,
    connections,
    roomEventHandlers,
    peers,
    onRoomBroadcast
  )

  const client = buildClient(
    peer.id,
    true,
    null,
    clientEventHandlers,
    async (event, data, metadata) => {
      onHostClientSend(event, data, metadata)
    }
  )

  return { room, client }
}

// Internal version that returns both client and connection
export async function joinRoomInternal(
  roomId: string,
  options?: RoomOptions & { connectionTimeout?: number }
): Promise<{ client: Client; connection: Connection }> {
  // Create TinyPeer with auto-generated ID
  const peer = await createDataPeer(options)

  try {
    // Connect to host
    const connection = await peer.connect(roomId, {
      metadata: options?.metadata,
      connectionTimeout: options?.connectionTimeout,
    })

    // Create event handlers map
    const eventHandlers = new Map<
      string,
      Array<(data: unknown, from: string) => void>
    >()

    // Build client
    const client = buildClient(
      peer.id,
      false,
      connection,
      eventHandlers,
      async () => {
        throw new Error('Client should not call onSend directly')
      }
    )

    return { client, connection }
  } catch (error) {
    peer.destroy()
    throw new Error(
      `Failed to join room: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

// Join an existing room as a client
export async function joinRoom(
  roomId: string,
  options?: RoomOptions & { connectionTimeout?: number }
): Promise<Client> {
  const { client } = await joinRoomInternal(roomId, options)
  return client
}

// Attempt to join a room, creates it if it doesn't exist
export async function joinOrCreateRoom(
  roomId: string,
  options?: RoomOptions
): Promise<{ room?: HostRoom; client: Client }> {
  // Try to join first with a short timeout
  try {
    const client = await joinRoom(roomId, {
      ...options,
      connectionTimeout: 1000,
    })
    return { client }
  } catch {
    // Failed to join - room doesn't exist, create it
    const result = await createRoom(roomId, options)
    return result
  }
}
