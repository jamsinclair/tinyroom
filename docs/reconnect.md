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
console.log('My reconnection token:', client.reconnectionState.token)
```

**Important:** The `client.reconnectionState.token` is the same as the stable ID and serves as the reconnection credential. Keep it secure and never expose it to other peers.

## Managing Stable IDs

Clear stored stable IDs (e.g., on logout):

```typescript
// Host
room.clearReconnectionData()

// Client
client.clearReconnectionData()
```

## Persisting Room ID Across Page Refreshes

When `persistAcrossRefresh` is enabled, TinyRoom automatically tracks the current room ID and your role (host/client) in sessionStorage. This allows you to rejoin the room after a page refresh without storing the room ID yourself.

### Smart Session Resumption with `joinOrCreateRoom`

**Recommended approach:** Use `joinOrCreateRoom` with `persistAcrossRefresh: true` for automatic session resumption after page refreshes.

```typescript
import { joinOrCreateRoom } from 'tinyroom/reconnect'

// First visit - creates or joins room
const { room, client } = await joinOrCreateRoom('game-123', {
  reconnection: { persistAcrossRefresh: true }
})

if (room) {
  console.log('Created room - I am host')
} else {
  console.log('Joined existing room - I am client')
}

// After page refresh - SAME CODE automatically resumes previous role!
// - If you were host: reclaims host role
// - If you were client: rejoins as same client with stable ID
// - Session mismatch or failure: falls back to normal join-or-create behavior
```

**How it works:**
1. Checks sessionStorage for a recent session
2. If session exists AND roomId matches the requested room → attempts to resume previous role
3. If session resume fails OR no session exists → falls back to normal try-join-then-create behavior
4. Only activates when `persistAcrossRefresh: true`

**Safety features:**
- Only resumes if the requested roomId matches the stored session
- Silently falls back to normal behavior on any error
- No breaking changes - pure enhancement

### Manual Session Management with `getRecentSession()`

For advanced use cases where you need explicit control, use `getRecentSession()` directly.

**Returns:**
```typescript
{
  roomId: string
  role: 'host' | 'client'
} | null
```

**Usage:**
```typescript
import { getRecentSession, createRoom, joinRoom } from 'tinyroom/reconnect'

// On page load - check for recent session
const session = getRecentSession()

if (session.role === 'host') {
    const { room, client } = await createRoom(session.roomId, {
      reconnection: { persistAcrossRefresh: true }
    })
    console.log('Reclaimed host role after refresh!')
} else if (session.role === 'client') {
    const client = await joinRoom(session.roomId, {
      reconnection: { persistAcrossRefresh: true }
    })
    console.log('Rejoined as client after refresh!')
} else {
  // No recent session - show UI to join/create
  showJoinRoomUI()
}
```

**Important:**
- Only tracks rooms created/joined with `persistAcrossRefresh: true`
- Automatically cleared when:
  - Client calls `client.leave()`
  - Host calls `room.close()`
  - Reconnection fails after max retries
- Uses sessionStorage (one room per browser tab)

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
  metadata: { username: 'Alice' }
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
  metadata: { username: 'Bob' }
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

## Stable IDs and Identity Security

In reconnection mode, `client.id` returns the **stable ID** instead of the physical connection ID. This provides:

- **Persistent identity** across disconnections (stored in sessionStorage)
- **Security through randomness** - stable IDs are generated using `crypto.randomUUID()`
- **Reconnection authentication** - only clients with the correct stable ID can reconnect

The stable ID serves dual purposes:
1. **Public identifier** - Used for game logic, player lookups, and peer tracking
2. **Reconnection credential** - Proves identity when reconnecting after disconnect

**Security notes:**
- Stable IDs are cryptographically random UUIDs (prefixed with "stable-")
- Only the legitimate client knows their stable ID (stored in sessionStorage)
- Physical connection IDs change on reconnection, but stable IDs remain constant
- Never expose stable IDs to untrusted peers who shouldn't be able to impersonate

```typescript
// client.id returns stable ID (consistent across reconnections)
console.log('My ID:', client.id)  // "stable-a1b2c3d4-..."

// Host's peers map uses stable IDs as keys
for (const [stableId, peer] of room.peers) {
  console.log('Stable ID:', stableId)  // "stable-x9y8z7..."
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
