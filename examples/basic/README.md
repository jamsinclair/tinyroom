# TinyRoom Basic Example

A minimal chat room example demonstrating core TinyRoom features without reconnection.

## Features Demonstrated

- **Creating rooms**: Using `createRoom()` to establish a room
- **Joining rooms**: Using `joinRoom()` to connect as a client
- **Host as player**: Host participates in the room just like any other client
- **Message routing**: Client → Host → Broadcast pattern
- **Lifecycle events**: `onPeerJoin()` and `onPeerLeave()`
- **Peer management**: Kicking peers and closing rooms

## Running the Example

1. Start the development server from the project root:

   ```bash
   npm run dev
   ```

2. Open the host page in one browser tab:

   ```
   http://localhost:5173/examples/basic/host.html
   ```

3. Open the client page in another tab (or different browser):

   ```
   http://localhost:5173/examples/basic/client.html
   ```

4. Copy the room ID from the host page and paste it into the client
5. Enter a username (optional) and click "Join Room"
6. Start chatting!

## How It Works

### Host Side

The host creates a room and receives two objects:

- `room` - Room management interface (host-only powers)
- `client` - Client interface (same as everyone else)

```javascript
const { room, client } = await createRoom(roomId)

// Host manages the room
room.onPeerJoin(peer => {
  console.log(`${peer.id} joined`)
})

room.on('chat', (data, fromId) => {
  // Relay to everyone
  room.broadcast('chat', { from: fromId, ...data })
})

// Host also participates as a client
client.send('chat', { text: 'Hello!' })
client.on('chat', data => {
  console.log(`${data.from}: ${data.text}`)
})
```

### Client Side

Clients join a room and use the client interface:

```javascript
const client = await joinRoom(roomId)

// Send messages to host
client.send('chat', { text: 'Hi!' })

// Receive broadcasts from host
client.on('chat', data => {
  console.log(`${data.from}: ${data.text}`)
})
```

## Key Concepts

### Everyone is a Client

The philosophy is simple: **everyone is a client, the host just has extra powers**.

- Host uses `client` object to send/receive messages like everyone else
- Host uses `room` object for management (accepting peers, broadcasting, kicking)
- This keeps the mental model simple and consistent

### Message Flow

1. **Client sends** → Message goes to host via `client.send()`
2. **Host receives** → Host's `room.on()` handler is triggered
3. **Host validates** → Host can validate, modify, or reject the message
4. **Host broadcasts** → Host relays to all clients via `room.broadcast()`
5. **Everyone receives** → All clients (including host's client) receive via `client.on()`

### Host as Player

When the host wants to participate in the game/chat, they use their `client` object:

```javascript
// Host sends a chat message
client.send('chat', { text: 'Hello from host!' })

// This triggers the host's own room.on() handler
room.on('chat', (data, fromId) => {
  // fromId will be the host's own ID
  room.broadcast('chat', { from: fromId, ...data })
})

// The broadcast reaches everyone, including host's client.on()
client.on('chat', data => {
  // Host sees their own message here too
})
```

## Testing Features

### Send Messages

- Type in the message input and click "Send" (or press Enter)
- Messages are sent to the host, validated, and broadcast to all clients

### Kick a Peer (Host Only)

- Click the "Kick" button on any client in the peers list
- The client will be disconnected and removed from the room

### Leave Room (Client)

- Click "Leave Room" to intentionally disconnect
- The host will be notified via `onPeerLeave()`

### Close Room (Host)

- Click "Close Room" to shut down the entire room
- All clients will be disconnected

## Differences from Reconnect Example

This basic example does NOT include:

- Automatic reconnection after disconnects
- Stable peer identities across reconnections
- Health checks (ping/pong monitoring)
- Grace periods for temporary disconnections
- sessionStorage persistence

For those features, see the [reconnect example](../reconnect/).

## Next Steps

- Try the [reconnect example](../reconnect/) for automatic reconnection
- See the main [README](../../README.md) for full API documentation
- Check out the [reconnection docs](../../docs/reconnect.md) for advanced features
