# TinyRoom Reconnection Layer

The reconnection layer adds automatic reconnection, health checks, and stable peer identities to TinyRoom.

## Installation

```bash
npm install tinyroom
```

## Usage

Import from `tinyroom/reconnect` instead of `tinyroom`:

```typescript
import { createRoom, joinRoom, joinOrCreateRoom } from 'tinyroom/reconnect'
```

## Key Features

**Stable Peer Identities:**
- Each peer gets a stable ID that persists across disconnections
- Stored in sessionStorage (optional, configurable)
- Host maintains mapping between stable IDs and physical connection IDs

**Automatic Reconnection:**
- Clients automatically reconnect after network failures
- Exponential backoff between retry attempts
- Configurable max retries

**Health Checks:**
- Periodic ping/pong to detect silent connection failures
- Configurable interval and failure threshold
- Triggers reconnection when health checks fail

**Grace Periods:**
- Host waits before considering a peer permanently gone
- Allows temporary disconnections without losing peer state
- Configurable timeout period

## Configuration Options

```typescript
const { room, client } = await createRoom('my-room', {
  reconnection: {
    timeout: 30000,                      // Grace period before timeout (ms)
    maxRetries: 10,                      // Max reconnection attempts
    backoff: 1000,                       // Initial backoff delay (ms), exponential
    persistAcrossRefresh: true,          // Store stable ID in sessionStorage
    healthCheckInterval: 10000,          // Ping interval (ms), null to disable
    healthCheckFailureThreshold: 2,      // Consecutive failures before disconnect
  }
})
```

**Defaults:**
- `timeout`: 30000ms (30 seconds)
- `maxRetries`: 10
- `backoff`: 1000ms
- `persistAcrossRefresh`: true
- `healthCheckInterval`: 10000ms (10 seconds)
- `healthCheckFailureThreshold`: 2

## Enhanced Host Events

### `room.onPeerDisconnected(handler)`

Called when a peer disconnects (grace period starts).

```typescript
room.onPeerDisconnected((peerId) => {
  console.log(`${peerId} disconnected, waiting for reconnect..`)
  pausePlayerAnimation(peerId)
  showDisconnectedIndicator(peerId)
})
```

### `room.onPeerReconnected(handler)`

Called when a peer reconnects within the grace period.

```typescript
room.onPeerReconnected((peerId) => {
  console.log(`${peerId} reconnected!`)
  resumePlayerAnimation(peerId)

  // Send current state
  room.sendToPeer('sync', getCurrentGameState(), peerId)
})
```

### `room.onPeerLeave(handler)` (Enhanced)

In reconnection mode, receives a `reason` parameter.

```typescript
room.onPeerLeave((peerId, reason) => {
  if (reason === 'intentional') {
    console.log(`${peerId} left on purpose`)
  } else if (reason === 'timeout') {
    console.log(`${peerId} timed out after disconnecting`)
  }
  removePlayer(peerId)
})
```

## Enhanced Client Events

### `client.onReconnecting(handler)`

Called when reconnection attempt starts.

```typescript
client.onReconnecting((attempt) => {
  console.log(`Reconnection attempt ${attempt}...`)
  showReconnectingUI()
})
```

### `client.onReconnected(handler)`

Called when successfully reconnected.

```typescript
client.onReconnected(() => {
  console.log('Reconnected successfully!')
  hideReconnectingUI()
})
```

### `client.onReconnectionFailed(handler)`

Called when max retries exceeded.

```typescript
client.onReconnectionFailed(() => {
  console.log('Could not reconnect')
  showErrorUI('Connection lost')
})
```

## Reconnection State

Access reconnection state information:

```typescript
// Host
console.log('Host stable ID:', room.reconnectionState.stableId)

// Client
console.log('Am I reconnecting?', client.reconnectionState.isReconnecting)
console.log('Attempt number:', client.reconnectionState.attempt)
console.log('My stable ID:', client.reconnectionState.stableId)
```

## Managing Stable IDs

Clear stored stable IDs (e.g., on logout):

```typescript
// Host
room.clearReconnectionData()

// Client
client.clearReconnectionData()
```

## Host Controls for Testing

The reconnection layer adds a second parameter to `peer.close()`:

```typescript
room.onPeerJoin((peer) => {
  // Kick peer (blocks reconnection)
  peer.close('You have been kicked')

  // Simulate disconnect (allows reconnection)
  peer.close(undefined, true)
})
```

## Example: Game with Reconnection

```typescript
import { createRoom, joinRoom } from 'tinyroom/reconnect'

// HOST
const { room, client } = await createRoom('game-123', {
  metadata: { username: 'Alice' },
  reconnection: {
    timeout: 30000,
    healthCheckInterval: 10000,
  }
})

// Track disconnected players
room.onPeerDisconnected((peerId) => {
  console.log(`${peerId} disconnected, waiting...`)
  pausePlayer(peerId)
  showDisconnectedBadge(peerId)
})

room.onPeerReconnected((peerId) => {
  console.log(`${peerId} reconnected!`)
  resumePlayer(peerId)
  hideDisconnectedBadge(peerId)

  // Sync current state
  room.sendToPeer('sync', {
    gameState: getCurrentGameState()
  }, peerId)
})

room.onPeerLeave((peerId, reason) => {
  if (reason === 'timeout') {
    console.log(`${peerId} timed out`)
  } else if (reason === 'intentional') {
    console.log(`${peerId} left`)
  }
  removePlayer(peerId)
})

// CLIENT
const client = await joinRoom('game-123', {
  metadata: { username: 'Bob' },
  reconnection: {
    timeout: 30000,
    maxRetries: 10,
  }
})

client.onReconnecting((attempt) => {
  console.log(`Reconnecting... attempt ${attempt}`)
  showReconnectingModal()
})

client.onReconnected(() => {
  console.log('Reconnected!')
  hideReconnectingModal()
})

client.onReconnectionFailed(() => {
  console.log('Could not reconnect')
  showErrorScreen('Connection lost')
})

client.on('sync', (data) => {
  // Restore state after reconnection
  applyGameState(data.gameState)
})

// Intentional leave
function onLogout() {
  client.clearReconnectionData()  // Clear stable ID
  client.leave()
}
```

## Stable ID vs Physical ID

In reconnection mode:

- **Stable ID**: Persists across disconnections, stored in sessionStorage
- **Physical ID**: Changes with each new WebRTC connection

Host maintains the mapping. Developers always work with stable IDs.

```typescript
// Host's peers map uses stable IDs
for (const [stableId, peer] of room.peers) {
  console.log('Stable ID:', stableId)
  console.log('Metadata:', peer.metadata)
}
```

## Working Example

See the [reconnection example](examples/reconnect/) for a complete working demo with:
- Host controls (simulate disconnect, kick peer)
- Client reconnection UI
- Health checks
- Grace periods
- All lifecycle events

Run it locally:
```bash
git clone https://github.com/jamsinclair/tinyroom.git
cd tinyroom
npm install
npm run examples
# Open http://localhost:5173/examples/reconnect/host.html
```
