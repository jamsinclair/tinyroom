import {
  createRoom as createBaseRoom,
  joinRoomInternal,
  type HostRoom,
  type Client,
  type RoomOptions,
} from './room.js'
import type { Connection } from 'tinypeer'

export type ReconnectionOptions = {
  timeout?: number
  maxRetries?: number
  backoff?: number
  persistAcrossRefresh?: boolean
  healthCheckInterval?: number | null
  healthCheckFailureThreshold?: number
}

const DEFAULT_RECONNECTION_OPTIONS: Required<
  Omit<ReconnectionOptions, 'healthCheckInterval'>
> & { healthCheckInterval: number | null } = {
  timeout: 30000,
  maxRetries: 10,
  backoff: 1000,
  persistAcrossRefresh: true,
  healthCheckInterval: 10000,
  healthCheckFailureThreshold: 2,
}

type PeerHandle = {
  id: string
  metadata?: unknown
  isHost: boolean
  close: (reason?: string, allowReconnect?: boolean) => void
}

export type ReconnectableHostRoom = Omit<HostRoom, 'onPeerLeave'> & {
  id: string
  peers: Map<string, { id: string; metadata?: unknown }>
  on(event: string, handler: (data: unknown, fromId: string) => void): void
  broadcast(event: string, data: unknown, metadata?: unknown): Promise<void>
  sendToPeer(
    event: string,
    data: unknown,
    target: string | string[],
    metadata?: unknown
  ): Promise<void>
  onPeerJoin(handler: (peer: PeerHandle) => void): void
  onPeerLeave(
    handler: (peerId: string, reason?: 'intentional' | 'timeout') => void
  ): void
  onPeerDisconnected(handler: (peerId: string) => void): void
  onPeerReconnected(handler: (peerId: string) => void): void
  close(options?: { preserveHostState?: boolean }): Promise<void>
  reconnectionState: {
    stableId: string
  }
  clearReconnectionData(): void
}

export type ReconnectableClient = Client & {
  id: string
  send(event: string, data: unknown, metadata?: unknown): Promise<void>
  on(event: string, handler: (data: unknown, fromId: string) => void): void
  onClose(handler: (reason: string) => void): void
  onError(handler: (error: Error) => void): void
  leave(): Promise<void>
  onReconnecting(handler: (attempt: number) => void): void
  onReconnected(handler: () => void): void
  onReconnectionFailed(handler: () => void): void
  reconnectionState: {
    isReconnecting: boolean
    attempt: number
    stableId: string
    token: string
  }
  clearReconnectionData(): void
}

type HostReconnectionState = {
  stableIdMap: Map<string, string>
  physicalToStableMap: Map<string, string>
  tokenMap: Map<string, string>
  disconnectedPeers: Map<
    string,
    {
      physicalId: string
      metadata: unknown
      timeout: ReturnType<typeof setTimeout>
      disconnectedAt: number
    }
  >
  intentionalLeaves: Set<string>
}

type ClientReconnectionState = {
  intentionalLeave: boolean
  kickedByHost: boolean
  roomClosing: boolean
  isReconnecting: boolean
}

function generateStableId(): string {
  return `stable-${crypto.randomUUID()}`
}

function generateReconnectionToken(): string {
  return crypto.randomUUID()
}

const STORAGE_KEYS = {
  currentRoom: 'tinyroom:current',
  stableId: (roomId: string) =>
    `tinyroom:stableId:${roomId}:client`,
  token: (roomId: string) =>
    `tinyroom:token:${roomId}:client`,
  hostState: (roomId: string) => `tinyroom:host-state:${roomId}`,
} as const

function getFromStorage(key: string): string | null {
  if (typeof sessionStorage === 'undefined') return null
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function saveToStorage(key: string, value: string): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.setItem(key, value)
  } catch {
    // sessionStorage not available or full
  }
}

function removeFromStorage(key: string): void {
  if (typeof sessionStorage === 'undefined') return
  try {
    sessionStorage.removeItem(key)
  } catch {
    // Ignore errors
  }
}

function saveCurrentRoomId(roomId: string): void {
  saveToStorage(STORAGE_KEYS.currentRoom, roomId)
}

function clearCurrentRoomId(): void {
  removeFromStorage(STORAGE_KEYS.currentRoom)
}

export function getRecentSession(): {
  roomId: string
  role: 'host' | 'client'
} | null {
  const roomId = getFromStorage(STORAGE_KEYS.currentRoom)
  if (!roomId) return null

  // Check if host state exists to determine if this was a host
  const hostState = loadHostState(roomId)
  if (hostState) {
    return { roomId, role: 'host' }
  }

  // Check if client stable ID exists
  const clientStableId = getFromStorage(STORAGE_KEYS.stableId(roomId, 'client'))
  if (clientStableId) {
    return { roomId, role: 'client' }
  }

  return null
}

type HostStateSnapshot = {
  roomId: string
  hostStableId: string
  peerStableIds: string[]
  peerMetadata: Record<string, unknown>
}

function saveHostState(roomId: string, state: HostStateSnapshot): void {
  saveToStorage(STORAGE_KEYS.hostState(roomId), JSON.stringify(state))
}

function loadHostState(roomId: string): HostStateSnapshot | null {
  const data = getFromStorage(STORAGE_KEYS.hostState(roomId))
  if (!data) return null
  try {
    return JSON.parse(data) as HostStateSnapshot
  } catch {
    return null
  }
}

function clearHostState(roomId: string): void {
  removeFromStorage(STORAGE_KEYS.hostState(roomId))
}

function getOrCreateStableId(
  roomId: string,
  suffix: string,
  persist: boolean
): string {
  if (!persist) {
    return generateStableId()
  }

  const key = STORAGE_KEYS.stableId(roomId, suffix)
  const existing = getFromStorage(key)

  if (existing) {
    return existing
  }

  const newId = generateStableId()
  saveToStorage(key, newId)
  return newId
}

function getOrCreateToken(
  roomId: string,
  suffix: string,
  persist: boolean
): string {
  if (!persist) {
    return generateReconnectionToken()
  }

  const key = STORAGE_KEYS.token(roomId, suffix)
  const existing = getFromStorage(key)

  if (existing) {
    return existing
  }

  const newToken = generateReconnectionToken()
  saveToStorage(key, newToken)
  return newToken
}

function createHostReconnectionState(
  hostStableId: string,
  hostPhysicalId: string,
  hostToken: string
): HostReconnectionState {
  const state: HostReconnectionState = {
    stableIdMap: new Map(),
    physicalToStableMap: new Map(),
    tokenMap: new Map(),
    disconnectedPeers: new Map(),
    intentionalLeaves: new Set(),
  }

  state.stableIdMap.set(hostStableId, hostPhysicalId)
  state.physicalToStableMap.set(hostPhysicalId, hostStableId)
  state.tokenMap.set(hostStableId, hostToken)

  return state
}

function createClientReconnectionState(): ClientReconnectionState {
  return {
    intentionalLeave: false,
    kickedByHost: false,
    roomClosing: false,
    isReconnecting: false,
  }
}

function shouldAttemptReconnect(state: ClientReconnectionState): boolean {
  return (
    !state.intentionalLeave &&
    !state.kickedByHost &&
    !state.roomClosing &&
    !state.isReconnecting
  )
}

function updatePeerMapping(
  state: HostReconnectionState,
  stableId: string,
  physicalId: string
): void {
  // Remove old physical ID mapping if it exists
  const oldPhysicalId = state.stableIdMap.get(stableId)
  if (oldPhysicalId && oldPhysicalId !== physicalId) {
    state.physicalToStableMap.delete(oldPhysicalId)
  }

  // Set new mappings
  state.stableIdMap.set(stableId, physicalId)
  state.physicalToStableMap.set(physicalId, stableId)
}

function removePeerMapping(
  state: HostReconnectionState,
  stableId: string
): void {
  const physicalId = state.stableIdMap.get(stableId)

  state.stableIdMap.delete(stableId)

  if (physicalId) {
    state.physicalToStableMap.delete(physicalId)
  }
}

function wrapClient(
  initialClient: Client,
  roomId: string,
  options: RoomOptions,
  reconnectionOptions: Required<ReconnectionOptions>,
  stableId: string,
  token: string,
  isHost: boolean,
  initialConnection: Connection | null
): ReconnectableClient {
  let currentClient = initialClient
  let currentConnection = initialConnection
  const state = createClientReconnectionState()
  const eventHandlers = new Map<
    string,
    Array<(data: unknown, from: string) => void>
  >()

  // Lifecycle handlers
  let reconnectingHandler: ((attempt: number) => void) | null = null
  let reconnectedHandler: (() => void) | null = null
  let reconnectionFailedHandler: (() => void) | null = null
  let userCloseHandler: ((reason: string) => void) | null = null
  let userErrorHandler: ((error: Error) => void) | null = null

  // Health check state for client
  type ClientHealthState = {
    lastSuccessfulPing: number
    consecutiveFailures: number
    healthCheckTimer: ReturnType<typeof setInterval> | null
  }
  let clientHealth: ClientHealthState | null = null

  function startClientHealthCheck() {
    if (!reconnectionOptions.healthCheckInterval) return
    if (isHost) return // Host uses host-side health monitoring

    const timer = setInterval(async () => {
      try {
        await currentClient.ping()
        if (clientHealth) {
          clientHealth.lastSuccessfulPing = Date.now()
          clientHealth.consecutiveFailures = 0
        }
      } catch {
        if (clientHealth) {
          clientHealth.consecutiveFailures++

          if (
            clientHealth.consecutiveFailures >=
            reconnectionOptions.healthCheckFailureThreshold
          ) {
            stopClientHealthCheck()
            // Force connection close to trigger existing reconnection logic
            if (currentConnection) {
              currentConnection.close()
            }
          }
        }
      }
    }, reconnectionOptions.healthCheckInterval)

    clientHealth = {
      lastSuccessfulPing: Date.now(),
      consecutiveFailures: 0,
      healthCheckTimer: timer,
    }
  }

  function stopClientHealthCheck() {
    if (clientHealth?.healthCheckTimer) {
      clearInterval(clientHealth.healthCheckTimer)
    }
    clientHealth = null
  }

  // Helper to setup internal message listeners
  function setupInternalListeners(client: Client) {
    // Listen for host kicked message
    client.on('_host_kicked', () => {
      state.kickedByHost = true
      // Stop health check when kicked
      stopClientHealthCheck()
    })

    // Use built-in onClose to detect room closure
    client.onClose(reason => {
      if (reason === 'room closed') {
        state.roomClosing = true
        // Stop health check immediately when room closes
        stopClientHealthCheck()
      }

      // Call user's close handler if registered
      if (userCloseHandler) {
        userCloseHandler(reason)
      }

      // Trigger reconnection logic for non-host clients on connection close
      if (
        !isHost &&
        reason === 'connection closed' &&
        shouldAttemptReconnect(state)
      ) {
        attemptReconnection()
      }
    })
  }

  async function attemptReconnection() {
    // Stop health check during reconnection
    stopClientHealthCheck()

    state.isReconnecting = true
    let attempt = 0

    while (attempt < reconnectionOptions.maxRetries) {
      attempt++

      if (reconnectingHandler) {
        reconnectingHandler(attempt)
      }

      const delay = reconnectionOptions.backoff * Math.pow(2, attempt - 1)
      await new Promise(resolve => setTimeout(resolve, delay))

      try {
        const metadata = { _stableId: stableId, _token: token }

        const result = await joinRoomInternal(roomId, {
          ...options,
          metadata,
          connectionTimeout: 2000,
        })

        currentClient = result.client
        currentConnection = result.connection

        setupInternalListeners(currentClient)
        rewireEventHandlers(currentClient)

        state.isReconnecting = false

        // Restart health check after successful reconnection
        startClientHealthCheck()

        if (reconnectedHandler) {
          reconnectedHandler()
        }

        return
      } catch (error) {
        // Continue to next attempt
      }
    }

    state.isReconnecting = false

    // Clear current room tracking on final reconnection failure
    clearCurrentRoomId()

    if (reconnectionFailedHandler) {
      reconnectionFailedHandler()
    }
  }

  function rewireEventHandlers(newClient: Client) {
    for (const [event, handlers] of eventHandlers) {
      if (!event.startsWith('_')) {
        for (const handler of handlers) {
          newClient.on(event, handler)
        }
      }
    }
  }

  // Setup internal listeners for all clients
  setupInternalListeners(currentClient)

  // Setup error handler if provided
  if (!isHost && currentConnection) {
    currentClient.onError(error => {
      // Suppress data channel errors when room is closing
      if (state.roomClosing && error.message.includes('Data channel error')) {
        return
      }

      if (userErrorHandler) {
        userErrorHandler(error)
      }
    })
  }

  // Start health check for non-host clients
  if (!isHost && currentConnection) {
    startClientHealthCheck()
  }

  return {
    get id() {
      return stableId
    },
    async send(
      event: string,
      data: unknown,
      metadata?: unknown
    ): Promise<void> {
      if (state.isReconnecting && !isHost) {
        throw new Error('Cannot send while reconnecting')
      }

      const enrichedMetadata = { ...(metadata as object), _stableId: stableId }
      await currentClient.send(event, data, enrichedMetadata)
    },
    on(event: string, handler: (data: unknown, fromId: string) => void): void {
      if (!eventHandlers.has(event)) {
        eventHandlers.set(event, [])
      }
      eventHandlers.get(event)!.push(handler)

      currentClient.on(event, handler)
    },
    async ping(): Promise<number> {
      if (state.isReconnecting && !isHost) {
        throw new Error('Cannot ping while reconnecting')
      }
      return currentClient.ping()
    },
    onClose(handler: (reason: string) => void): void {
      userCloseHandler = handler
    },
    onError(handler: (error: Error) => void): void {
      userErrorHandler = handler
    },
    async leave(): Promise<void> {
      state.intentionalLeave = true

      // Stop health check before leaving
      stopClientHealthCheck()

      await currentClient.send('_intentional_leave', { stableId })
      await new Promise(resolve => setTimeout(resolve, 100))

      currentClient.leave()

      // Clear current room tracking
      clearCurrentRoomId()

      // Clear client reconnection data for non-host clients
      if (!isHost) {
        removeFromStorage(STORAGE_KEYS.stableId(roomId, 'client'))
        removeFromStorage(STORAGE_KEYS.token(roomId, 'client'))
      }
    },
    onReconnecting(handler: (attempt: number) => void): void {
      reconnectingHandler = handler
    },
    onReconnected(handler: () => void): void {
      reconnectedHandler = handler
    },
    onReconnectionFailed(handler: () => void): void {
      reconnectionFailedHandler = handler
    },
    reconnectionState: {
      get isReconnecting() {
        return state.isReconnecting
      },
      get attempt() {
        return 0
      },
      get stableId() {
        return stableId
      },
      get token() {
        return token
      },
    },
    clearReconnectionData(): void {
      if (!isHost) {
        removeFromStorage(STORAGE_KEYS.stableId(roomId, 'client'))
        removeFromStorage(STORAGE_KEYS.token(roomId, 'client'))
      }
    },
  }
}

function wrapHostRoom(
  initialRoom: HostRoom,
  roomId: string,
  reconnectionOptions: Required<
    Omit<ReconnectionOptions, 'healthCheckInterval'>
  > & { healthCheckInterval: number | null },
  stableId: string,
  token: string,
  restoredState?: HostStateSnapshot
): ReconnectableHostRoom {
  const state = createHostReconnectionState(stableId, initialRoom.id, token)
  const wrappedPeers = new Map<string, { id: string; metadata?: unknown }>()
  const peerHandles = new Map<string, { close: (reason?: string) => void }>()

  // Health check state
  type PeerHealthState = {
    lastSuccessfulPing: number
    consecutiveFailures: number
    healthCheckTimer: ReturnType<typeof setInterval> | null
  }
  const peerHealth = new Map<string, PeerHealthState>()

  function startHealthCheck(peerStableId: string) {
    if (!reconnectionOptions.healthCheckInterval || peerStableId === stableId) {
      return
    }

    const physicalId = state.stableIdMap.get(peerStableId)
    if (!physicalId) {
      return
    }

    const timer = setInterval(async () => {
      try {
        await initialRoom.ping(physicalId)
        const health = peerHealth.get(peerStableId)
        if (health) {
          health.lastSuccessfulPing = Date.now()
          health.consecutiveFailures = 0
        }
      } catch {
        const health = peerHealth.get(peerStableId)
        if (health) {
          health.consecutiveFailures++
          if (
            health.consecutiveFailures >=
            reconnectionOptions.healthCheckFailureThreshold
          ) {
            stopHealthCheck(peerStableId)
            // Force connection close to trigger existing disconnect handlers
            const peerHandle = peerHandles.get(peerStableId)
            if (peerHandle) {
              peerHandle.close()
            }
          }
        }
      }
    }, reconnectionOptions.healthCheckInterval)

    peerHealth.set(peerStableId, {
      lastSuccessfulPing: Date.now(),
      consecutiveFailures: 0,
      healthCheckTimer: timer,
    })
  }

  function stopHealthCheck(peerStableId: string) {
    const health = peerHealth.get(peerStableId)
    if (health?.healthCheckTimer) {
      clearInterval(health.healthCheckTimer)
    }
    peerHealth.delete(peerStableId)
  }

  const hostPeer = initialRoom.peers.get(initialRoom.id)
  if (hostPeer) {
    wrappedPeers.set(stableId, hostPeer)
  }

  // Restore peer mappings from previous session if available
  if (restoredState) {
    for (const peerStableId of restoredState.peerStableIds) {
      const metadata = restoredState.peerMetadata[peerStableId]
      wrappedPeers.set(peerStableId, {
        id: peerStableId,
        metadata,
      })
    }
  }

  // Helper to save current host state
  function persistHostState() {
    const peerStableIds = Array.from(wrappedPeers.keys()).filter(
      id => id !== stableId
    )
    const peerMetadata: Record<string, unknown> = {}
    for (const [peerId, peer] of wrappedPeers) {
      if (peerId !== stableId) {
        peerMetadata[peerId] = peer.metadata
      }
    }

    saveHostState(roomId, {
      roomId,
      hostStableId: stableId,
      peerStableIds,
      peerMetadata,
    })
  }

  let peerJoinHandler: ((peer: PeerHandle) => void) | null = null
  let peerLeaveHandler:
    | ((peerId: string, reason?: 'intentional' | 'timeout') => void)
    | null = null
  let peerDisconnectedHandler: ((peerId: string) => void) | null = null
  let peerReconnectedHandler: ((peerId: string) => void) | null = null
  let roomIsClosing = false

  initialRoom.on('_intentional_leave', data => {
    const { stableId: peerStableId } = data as { stableId: string }
    state.intentionalLeaves.add(peerStableId)
  })

  initialRoom.onPeerJoin(peer => {
    if (peer.isHost) {
      return
    }

    const metadata = peer.metadata as
      | { _stableId?: string; _token?: string }
      | undefined
    const providedStableId = metadata?._stableId
    const providedToken = metadata?._token
    const peerStableId = providedStableId || generateStableId()
    const peerToken = providedToken || generateReconnectionToken()

    // If peer provided a stableId, treat as potential reconnection attempt
    const isPotentialReconnection = !!providedStableId

    if (isPotentialReconnection) {
      // Validate token if this is a reconnection attempt
      const storedToken = state.tokenMap.get(peerStableId)
      if (storedToken && storedToken !== providedToken) {
        // Token mismatch - reject the connection
        peer.close()
        return
      }

      const disconnectedPeer = state.disconnectedPeers.get(peerStableId)
      if (disconnectedPeer) {
        // Normal reconnection after temporary disconnect
        clearTimeout(disconnectedPeer.timeout)
        state.disconnectedPeers.delete(peerStableId)

        updatePeerMapping(state, peerStableId, peer.id)
        wrappedPeers.set(peerStableId, {
          id: peerStableId,
          metadata: disconnectedPeer.metadata,
        })
        peerHandles.set(peerStableId, { close: peer.close })

        // Restart health check for reconnected peer (normal reconnection case)
        startHealthCheck(peerStableId)

        if (peerReconnectedHandler) {
          peerReconnectedHandler(peerStableId)
        }

        return
      } else if (wrappedPeers.has(peerStableId)) {
        // Host reconnection: peer exists in restored state but wasn't disconnected in this instance
        updatePeerMapping(state, peerStableId, peer.id)
        const existingPeer = wrappedPeers.get(peerStableId)!
        wrappedPeers.set(peerStableId, {
          id: peerStableId,
          metadata: existingPeer.metadata,
        })
        peerHandles.set(peerStableId, { close: peer.close })

        // Restart health check for reconnected peer (host reconnection case)
        startHealthCheck(peerStableId)

        if (peerReconnectedHandler) {
          peerReconnectedHandler(peerStableId)
        }

        return
      }
    }

    // Store the token for new peers
    state.tokenMap.set(peerStableId, peerToken)

    updatePeerMapping(state, peerStableId, peer.id)
    wrappedPeers.set(peerStableId, {
      id: peerStableId,
      metadata: peer.metadata,
    })
    peerHandles.set(peerStableId, { close: peer.close })

    // Start health check for new peer
    startHealthCheck(peerStableId)

    // Persist host state after peer joins
    persistHostState()

    if (peerJoinHandler) {
      peerJoinHandler({
        id: peerStableId,
        metadata: peer.metadata,
        isHost: false,
        close: (reason?: string, allowReconnect?: boolean) => {
          if (allowReconnect) {
            peer.close()
            return
          }

          if (reason) {
            initialRoom
              .sendToPeer('_host_kicked', { reason }, peer.id)
              .then(() => new Promise(resolve => setTimeout(resolve, 50)))
              .then(() => peer.close())
          } else {
            peer.close()
          }
        },
      })
    }
  })

  initialRoom.onPeerLeave(physicalId => {
    const peerStableId = state.physicalToStableMap.get(physicalId)

    if (!peerStableId) {
      return
    }

    // If room is closing, don't track disconnections - just clean up immediately
    if (roomIsClosing) {
      removePeerMapping(state, peerStableId)
      wrappedPeers.delete(peerStableId)
      stopHealthCheck(peerStableId)
      return
    }

    if (state.intentionalLeaves.has(peerStableId)) {
      state.intentionalLeaves.delete(peerStableId)
      removePeerMapping(state, peerStableId)
      wrappedPeers.delete(peerStableId)

      // Stop health check for intentionally leaving peer
      stopHealthCheck(peerStableId)

      // Persist host state after peer leaves
      persistHostState()

      if (peerLeaveHandler) {
        peerLeaveHandler(peerStableId, 'intentional')
      }

      return
    }

    const peerData = wrappedPeers.get(peerStableId)

    // Stop health check when peer disconnects
    stopHealthCheck(peerStableId)

    if (peerDisconnectedHandler) {
      peerDisconnectedHandler(peerStableId)
    }

    const timeout = setTimeout(() => {
      state.disconnectedPeers.delete(peerStableId)
      removePeerMapping(state, peerStableId)
      wrappedPeers.delete(peerStableId)

      // Persist host state after peer timeout
      persistHostState()

      if (peerLeaveHandler) {
        peerLeaveHandler(peerStableId, 'timeout')
      }
    }, reconnectionOptions.timeout)

    state.disconnectedPeers.set(peerStableId, {
      physicalId,
      metadata: peerData?.metadata,
      timeout,
      disconnectedAt: Date.now(),
    })
  })

  return {
    get id() {
      return initialRoom.id
    },
    get peers() {
      return wrappedPeers
    },
    on(event: string, handler: (data: unknown, fromId: string) => void): void {
      initialRoom.on(event, (data, fromId) => {
        const stableId = state.physicalToStableMap.get(fromId) || fromId
        handler(data, stableId)
      })
    },
    async broadcast(
      event: string,
      data: unknown,
      metadata?: unknown
    ): Promise<void> {
      await initialRoom.broadcast(event, data, metadata)
    },
    async sendToPeer(
      event: string,
      data: unknown,
      target: string | string[],
      metadata?: unknown
    ): Promise<void> {
      const targets = Array.isArray(target) ? target : [target]
      const physicalIds = targets
        .map(stableId => state.stableIdMap.get(stableId))
        .filter((id): id is string => id !== undefined)

      if (physicalIds.length > 0) {
        await initialRoom.sendToPeer(event, data, physicalIds, metadata)
      }
    },
    async ping(peerId: string): Promise<number> {
      const physicalId = state.stableIdMap.get(peerId)
      if (!physicalId) {
        throw new Error(`Peer ${peerId} not connected`)
      }
      return initialRoom.ping(physicalId)
    },
    onPeerJoin(handler: (peer: PeerHandle) => void): void {
      if (peerJoinHandler !== null) {
        throw new Error('onPeerJoin can only be called once')
      }
      peerJoinHandler = handler

      handler({
        id: stableId,
        metadata: hostPeer?.metadata,
        isHost: true,
        close: () => {
          throw new Error(
            'Host cannot close themselves. Use room.close() to close the room.'
          )
        },
      })

      for (const [peerStableId, peer] of wrappedPeers) {
        if (peerStableId !== stableId) {
          const peerHandle = peerHandles.get(peerStableId)

          if (peerHandle) {
            const physicalId = state.stableIdMap.get(peerStableId)

            handler({
              id: peerStableId,
              metadata: peer.metadata,
              isHost: false,
              close: (reason?: string, allowReconnect?: boolean) => {
                if (allowReconnect) {
                  peerHandle.close()
                  return
                }

                if (reason && physicalId) {
                  initialRoom
                    .sendToPeer('_host_kicked', { reason }, physicalId)
                    .then(() => new Promise(resolve => setTimeout(resolve, 50)))
                    .then(() => peerHandle.close())
                }
              },
            })
          }
        }
      }
    },
    onPeerLeave(
      handler: (peerId: string, reason?: 'intentional' | 'timeout') => void
    ): void {
      if (peerLeaveHandler !== null) {
        throw new Error('onPeerLeave can only be called once')
      }
      peerLeaveHandler = handler
    },
    onPeerDisconnected(handler: (peerId: string) => void): void {
      peerDisconnectedHandler = handler
    },
    onPeerReconnected(handler: (peerId: string) => void): void {
      peerReconnectedHandler = handler
    },
    async close(options?: { preserveHostState?: boolean }): Promise<void> {
      // Set flag to prevent onPeerDisconnected from firing
      roomIsClosing = true

      // Stop all health checks
      for (const peerStableId of peerHealth.keys()) {
        stopHealthCheck(peerStableId)
      }

      // Clear any pending disconnection timeouts
      for (const [_stableId, disconnectedPeer] of state.disconnectedPeers) {
        clearTimeout(disconnectedPeer.timeout)
      }
      state.disconnectedPeers.clear()

      // Use built-in room.close() which sends __room_closed__ internal message
      await initialRoom.close()

      // Clear host state when room is intentionally closed
      // Preserve state if simulating a host disconnect for testing
      if (!options?.preserveHostState) {
        clearHostState(roomId)
      }

      // Clear current room tracking
      clearCurrentRoomId()
    },
    reconnectionState: {
      get stableId() {
        return stableId
      },
    },
    clearReconnectionData(): void {
      clearHostState(roomId)
    },
  }
}

export async function createRoom(
  roomId: string,
  options?: RoomOptions & { reconnection?: ReconnectionOptions }
): Promise<{ room: ReconnectableHostRoom; client: ReconnectableClient }> {
  const reconnectionOptions = {
    ...DEFAULT_RECONNECTION_OPTIONS,
    ...options?.reconnection,
  }

  const restoredState = reconnectionOptions.persistAcrossRefresh
    ? loadHostState(roomId)
    : null

  const hostStableId = restoredState?.hostStableId || generateStableId()
  const hostToken = generateReconnectionToken()

  const validRestoredState = restoredState?.hostStableId === hostStableId
    ? restoredState
    : undefined

  try {
    const { room: baseRoom, client: baseClient } = await createBaseRoom(
      roomId,
      options
    )

    // Successfully reclaimed room (or created new one)
    const room = wrapHostRoom(
      baseRoom,
      roomId,
      reconnectionOptions,
      hostStableId,
      hostToken,
      validRestoredState
    )
    const client = wrapClient(
      baseClient,
      roomId,
      options || {},
      reconnectionOptions,
      hostStableId,
      hostToken,
      true,
      null
    )

    if (reconnectionOptions.persistAcrossRefresh) {
      saveCurrentRoomId(roomId)

      // Save initial host state so getRecentSession can detect the host role
      if (!validRestoredState) {
        saveHostState(roomId, {
          roomId,
          hostStableId,
          peerStableIds: [],
          peerMetadata: {},
        })
      }
    }

    return { room, client }
  } catch (error) {
    // Failed to create/reclaim room
    // Clear any stale host state
    clearHostState(roomId)
    throw error
  }
}

export async function joinRoom(
  roomId: string,
  options?: RoomOptions & {
    reconnection?: ReconnectionOptions
    connectionTimeout?: number
  }
): Promise<ReconnectableClient> {
  const reconnectionOptions = {
    ...DEFAULT_RECONNECTION_OPTIONS,
    ...options?.reconnection,
  }

  const clientStableId = getOrCreateStableId(
    roomId,
    'client',
    reconnectionOptions.persistAcrossRefresh
  )

  const clientToken = getOrCreateToken(
    roomId,
    'client',
    reconnectionOptions.persistAcrossRefresh
  )

  const metadata = {
    ...(options?.metadata as object),
    _stableId: clientStableId,
    _token: clientToken,
  }
  const { client: baseClient, connection } = await joinRoomInternal(roomId, {
    ...options,
    metadata,
  })

  const client = wrapClient(
    baseClient,
    roomId,
    options || {},
    reconnectionOptions,
    clientStableId,
    clientToken,
    false,
    connection
  )

  if (reconnectionOptions.persistAcrossRefresh) {
    saveCurrentRoomId(roomId)
  }

  return client
}

export async function joinOrCreateRoom(
  roomId: string,
  options?: RoomOptions & { reconnection?: ReconnectionOptions }
): Promise<{ room?: ReconnectableHostRoom; client: ReconnectableClient }> {
  const reconnectionOptions = {
    ...DEFAULT_RECONNECTION_OPTIONS,
    ...options?.reconnection,
  }

  if (reconnectionOptions.persistAcrossRefresh) {
    const session = getRecentSession()

    if (session?.roomId === roomId) {
      try {
        if (session.role === 'host') {
          return await createRoom(roomId, options)
        }

        const client = await joinRoom(roomId, {
          ...options,
          connectionTimeout: 1000,
        })
        return { client }
      } catch {
        // Session resume failed - fall through to normal behavior
      }
    }
  }

  try {
    const client = await joinRoom(roomId, {
      ...options,
      connectionTimeout: 1000,
    })
    return { client }
  } catch {
    // Join failed - room doesn't exist
    // Clear any client keys that were saved during the failed join attempt
    if (reconnectionOptions.persistAcrossRefresh) {
      removeFromStorage(STORAGE_KEYS.stableId(roomId, 'client'))
      removeFromStorage(STORAGE_KEYS.token(roomId, 'client'))
    }

    const result = await createRoom(roomId, options)
    return result
  }
}
