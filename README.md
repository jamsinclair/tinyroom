# TinyRoom

[![npm version](https://img.shields.io/npm/v/tinyroom.svg)](https://www.npmjs.com/package/tinyroom)
[![license](https://img.shields.io/npm/l/tinyroom.svg)](https://github.com/jamsinclair/tinyroom/blob/main/LICENSE.md)
[![bundlephobia minzipped size](https://badgen.net/bundlephobia/minzip/tinyroom)](https://bundlephobia.com/package/tinyroom)

> [!WARNING]
> This project is in early development. The API may change before a stable 1.0 release. Use with caution in production.

A minimalistic room/lobby system for multiplayer applications. Built on [TinyPeer](https://github.com/jamsinclair/tinypeer). Uses the PeerJS Server for signaling.

## Why TinyRoom?

- **Simple** - The room is the "server", everyone is a client (including host)
- **Reconnect** - Automatic reconnection with health checks and stable IDs
- **Tiny** - Minimal bundle size, zero dependencies beyond [TinyPeer](https://github.com/jamsinclair/tinypeer)
- **Flexible** - Two modes: basic rooms or rooms with automatic reconnection

Perfect for multiplayer games, collaborative tools, and real-time apps where one peer manages connections and game state (Host/Client pattern).

## Installation

```bash
npm install tinyroom
```

## Quick Start

### Basic Room (No Reconnection)

```typescript
import { createRoom, joinRoom } from 'tinyroom'

// HOST: Create room and manage connections
const { room, client } = await createRoom('game-123', {
  metadata: { username: 'Alice' }
})

// Manage room (host only)
room.onPeerJoin((peer) => {
  console.log(`${peer.id} joined`)
})

room.on('move', (data, fromId) => {
  // Validate and relay to everyone
  room.broadcast('move', { player: fromId, ...data })
})

// Play as client (same as everyone else)
client.send('move', { x: 5, y: 10 })
client.on('move', (data) => {
  console.log(`Player ${data.player} moved`)
})

// CLIENT: Join existing room
const client = await joinRoom('game-123', {
  metadata: { username: 'Bob' }
})

client.send('move', { x: 15, y: 20 })
client.on('move', (data) => {
  console.log(`Player ${data.player} moved`)
})
```

### With Automatic Reconnection

```typescript
import { createRoom, joinRoom } from 'tinyroom/reconnect'

// HOST
const { room, client } = await createRoom('game-123', {
  metadata: { username: 'Alice' },
  reconnection: {
    timeout: 30000,                    // Grace period before timeout
    healthCheckInterval: 10000,        // Ping every 10s
    persistAcrossRefresh: true         // Stable IDs across page refresh
  }
})

// Track disconnections and reconnections
room.onPeerDisconnected((peerId) => {
  console.log(`${peerId} disconnected, waiting...`)
})

room.onPeerReconnected((peerId) => {
  console.log(`${peerId} reconnected!`)
  room.sendToPeer('sync', getCurrentState(), peerId)
})

// CLIENT
const client = await joinRoom('game-123', {
  metadata: { username: 'Bob' },
  reconnection: { timeout: 30000 }
})

client.onReconnecting((attempt) => {
  console.log(`Reconnecting... attempt ${attempt}`)
})

client.onReconnected(() => {
  console.log('Reconnected successfully!')
})
```

See [reconnect.md](./docs/reconnect.md) for full documentation.

## API

### Factory Functions

#### `createRoom(roomId, options?)`

Creates a new room with the caller as host.

```typescript
import { createRoom } from 'tinyroom'

const { room, client } = await createRoom('my-room', {
  metadata: { username: 'Alice' },  // Optional: peer metadata
  // ... all TinyPeer options (host, port, path, etc.)
})
```

**Returns:** `{ room: HostRoom, client: Client }`
- `room` - Room management interface (host only)
- `client` - Client interface for the host (hosts participate as a regular player too)

#### `joinRoom(roomId, options?)`

Joins an existing room as a client.

```typescript
import { joinRoom } from 'tinyroom'

const client = await joinRoom('my-room', {
  metadata: { username: 'Bob' }
})
```

**Returns:** `Client`

**Throws:** If room doesn't exist or connection fails.

#### `joinOrCreateRoom(roomId, options?)`

Attempts to join a room, creates it if it doesn't exist.

```typescript
import { joinOrCreateRoom } from 'tinyroom'

const { client, room } = await joinOrCreateRoom('my-room', {
  metadata: { username: 'Charlie' }
})

if (room) {
  console.log('Created room - I am host')
  room.onPeerJoin((peer) => {
    console.log(`${peer.id} joined`)
  })
} else {
  console.log('Joined existing room')
}

// Everyone uses client the same way
client.send('hello', { message: 'Hi!' })
```

**Returns:** `{ room?: HostRoom, client: Client }`

### HostRoom Interface

The `room` object provides host-only management capabilities.

**Properties:**
- `id: string` - Room ID (same as host's peer ID)
- `peers: Map<string, Peer>` - All connected peers (including host)

**Methods:**

##### `room.on(event, handler)`

Receives custom messages from all clients.

```typescript
room.on('move', (data, fromId) => {
  console.log(`Client ${fromId} wants to move`, data)

  // Validate, process, then broadcast
  if (isValidMove(data)) {
    room.broadcast('move', { player: fromId, ...data })
  }
})
```

##### `room.broadcast(event, data, metadata?)`

Send message to all connected clients (including host's own client).

```typescript
await room.broadcast('game-start', { level: 1 })
```

##### `room.sendToPeer(event, data, target, metadata?)`

Send message to specific client(s).

```typescript
// Single target
await room.sendToPeer('welcome', { msg: 'Hi!' }, 'peer-123')

// Multiple targets
await room.sendToPeer('team-update', data, ['peer-1', 'peer-2'])
```

##### `room.ping(peerId)`

Measure latency to a specific peer.

```typescript
const latency = await room.ping('peer-123')
console.log(`Latency: ${latency}ms`)
```

##### `room.onPeerJoin(handler)`

Called when a peer joins. **Immediately fires for host and all existing peers.**

```typescript
room.onPeerJoin((peer) => {
  console.log(`${peer.id} joined`, peer.metadata)
  console.log(`Is host: ${peer.isHost}`)

  // Kick a peer
  if (shouldKick(peer)) {
    peer.close('You are not allowed')
  }
})
```

**Can only be called once.** The handler receives:
- `peer.id` - Peer's unique ID
- `peer.metadata` - Connection metadata
- `peer.isHost` - Whether this is the host
- `peer.close(reason?)` - Function to disconnect the peer

##### `room.onPeerLeave(handler)`

Called when a peer permanently leaves.

```typescript
room.onPeerLeave((peerId) => {
  console.log(`${peerId} left`)
  removeFromGame(peerId)
})
```

**Can only be called once.**

##### `room.close()`

Closes the room and disconnects all clients.

```typescript
await room.close()
```

### Client Interface

The `client` object is used by everyone (including host) for player behavior.

**Properties:**
- `id: string` - This client's peer ID

**Methods:**

##### `client.send(event, data, metadata?)`

Send message to host (who will process/relay it).

```typescript
await client.send('move', { x: 10, y: 20 })
```

##### `client.on(event, handler)`

Receive messages (broadcasts from host).

```typescript
client.on('move', (data, fromId) => {
  console.log(`Player ${fromId} moved to`, data)
  updateSprite(fromId, data.x, data.y)
})
```

##### `client.ping()`

Measure latency to host (client only, host should use `room.ping(peerId)`).

```typescript
const latency = await client.ping()
console.log(`Latency to host: ${latency}ms`)
```

##### `client.onClose(handler)`

Called when connection closes.

```typescript
client.onClose((reason) => {
  console.log('Connection closed:', reason)
})
```

##### `client.onError(handler)`

Called on connection errors.

```typescript
client.onError((error) => {
  console.error('Connection error:', error)
})
```

##### `client.leave()`

Disconnect from the room.

```typescript
client.leave()
```

## Reconnection

TinyRoom supports automatic reconnection with health checks and stable peer identities.

See [reconnect.md](./docs/reconnect.md) for full documentation.

## Examples

### Simple Chat Room

```typescript
import { createRoom, joinRoom } from 'tinyroom'

// HOST
const { room, client } = await createRoom('chat-123')

room.onPeerJoin((peer) => {
  console.log(`${peer.id} joined`)
  room.broadcast('user-joined', { userId: peer.id })
})

room.on('chat', (data, fromId) => {
  // Relay to everyone
  room.broadcast('chat', {
    from: fromId,
    message: data.message,
    timestamp: Date.now()
  })
})

// Host can chat too
client.send('chat', { message: 'Hello everyone!' })
client.on('chat', (data) => {
  displayMessage(data.from, data.message, data.timestamp)
})

// CLIENT
const client = await joinRoom('chat-123')

client.send('chat', { message: 'Hi!' })
client.on('chat', (data) => {
  displayMessage(data.from, data.message, data.timestamp)
})
```

### Multiplayer Game with Validation

```typescript
import { createRoom, joinRoom } from 'tinyroom'

// HOST
const { room, client } = await createRoom('game-123')

const gameState = {
  players: new Map(),
  started: false
}

room.onPeerJoin((peer) => {
  // Validate join
  if (gameState.started) {
    peer.close('Game already started')
    return
  }

  if (gameState.players.size >= 4) {
    peer.close('Room is full')
    return
  }

  // Initialize player
  gameState.players.set(peer.id, { x: 0, y: 0, health: 100 })

  // Send game state to new player
  room.sendToPeer('game-state', {
    players: Array.from(gameState.players.entries())
  }, peer.id)

  // Start when we have 4 players
  if (gameState.players.size === 4) {
    gameState.started = true
    room.broadcast('game-start', { timestamp: Date.now() })
  }
})

// Validate and relay moves
room.on('move', (data, fromId) => {
  const player = gameState.players.get(fromId)
  if (!player) return

  if (!isValidMove(player, data.x, data.y)) {
    room.sendToPeer('invalid-move', { reason: 'Out of bounds' }, fromId)
    return
  }

  // Update state
  player.x = data.x
  player.y = data.y

  // Relay to everyone
  room.broadcast('move', { playerId: fromId, x: data.x, y: data.y })
})

// Host plays too
client.send('move', { x: 10, y: 10 })
client.on('move', (data) => {
  updatePlayerSprite(data.playerId, data.x, data.y)
})

// CLIENT
const client = await joinRoom('game-123')

client.on('game-state', (data) => {
  initializeGame(data.players)
})

client.on('game-start', () => {
  startGameLoop()
})

client.on('move', (data) => {
  updatePlayerSprite(data.playerId, data.x, data.y)
})

// Send move
function onPlayerInput(x, y) {
  client.send('move', { x, y })
}
```

For reconnection examples, see [reconnect.md](./docs/reconnect.md).

## Advanced Topics

### Host as Player

The host uses their `client` object just like everyone else:

```typescript
const { room, client } = await createRoom('game-123')

// Host sends moves as a client
client.send('move', { x: 10, y: 10 })

// This triggers the room.on() handler
room.on('move', (data, fromId) => {
  // fromId will be the host's own ID when host sends
  room.broadcast('move', { player: fromId, ...data })
})

// Host receives broadcasts like everyone else
client.on('move', (data) => {
  updatePlayerSprite(data.player, data.x, data.y)
})
```

### Message Routing

**Client → Host:**
```typescript
client.send('move', data)  // Goes to host
```

**Host receives and processes:**
```typescript
room.on('move', (data, fromId) => {
  // Validate, process, then broadcast
  room.broadcast('move', { player: fromId, ...data })
})
```

**Everyone receives broadcast:**
```typescript
client.on('move', (data) => {
  // Both host and clients receive this
})
```

## Working Example

See the [reconnection example](examples/reconnect/) for a complete working demo with:
- Host controls (simulate disconnect, kick peer)
- Client reconnection UI
- Health checks
- Grace periods
- All lifecycle events

## Browser Support

Requires modern browsers with WebRTC support (ES2020+).

TinyRoom uses modern APIs and assumes recent browser versions. If you encounter browser-specific issues, please [open an issue](https://github.com/jamsinclair/tinyroom/issues).

## License

MIT

## Built With

- [TinyPeer](https://github.com/jamsinclair/tinypeer) - Minimalistic WebRTC peer-to-peer library

## Acknowledgements

Inspired by:
- [Colyseus](https://github.com/colyseus/colyseus)
- [PeerJS](https://peerjs.com/)
- [Trystero](https://github.com/dmotz/trystero)
