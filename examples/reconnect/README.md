# TinyRoom Reconnection Example

This example demonstrates the TinyRoom reconnection layer, which provides automatic reconnection with stable peer identities.

## Features Demonstrated

- **Stable IDs**: Each peer maintains a stable ID that persists across disconnections
- **Automatic Reconnection**: Clients automatically attempt to reconnect after network failures
- **Health Checks**: Periodic ping/pong to detect silent connection failures
- **Grace Period**: Host waits for a configurable timeout before considering a peer permanently gone
- **Intentional vs Unintentional Disconnects**: Different handling for intentional leaves vs network issues
- **Host Controls**: Host can kick peers or simulate disconnects for testing
- **Improved Logging**: Console logs prefixed with `[Host]` or `[Reconnection]` for easy debugging

## Running the Example

1. Start the development server from the project root:
   ```bash
   npm run dev
   ```

2. Open the host page in one browser tab:
   ```
   http://localhost:5173/examples/reconnect/host.html
   ```

3. Open the client page in another tab (or different browser):
   ```
   http://localhost:5173/examples/reconnect/client.html
   ```

4. Copy the room ID from the host page and paste it into the client
5. Enter a username and click "Join Room"

## Testing Reconnection Flows

### 1. Natural Reconnection
- **Client side**: Close and reopen the client tab within 30 seconds
- **Expected behavior**:
  - Host shows peer as "DISCONNECTED"
  - Client automatically attempts reconnection
  - Host recognizes returning peer by stable ID
  - Connection restored, messages work again

### 2. Simulate Disconnect (Host Controls)
- **Host side**: Click "Simulate Disconnect" button on a peer
- **What it does**: Closes the connection but allows reconnection
- **Expected behavior**:
  - Client enters reconnecting state
  - Client automatically reconnects
  - Stable ID preserved

### 3. Kick Peer (Host Controls)
- **Host side**: Click "Kick" button on a peer
- **What it does**: Sends kick message then closes connection
- **Expected behavior**:
  - Client receives kick notification
  - Client does NOT attempt reconnection
  - Peer is removed from host's list

### 4. Intentional Leave
- **Client side**: Click "Leave Room" button
- **What it does**: Sends intentional leave message
- **Expected behavior**:
  - Host immediately removes peer
  - No reconnection timeout period
  - `onPeerLeave` fires with `reason: 'intentional'`

### 5. Timeout After Disconnect
- **Client side**: Close tab or lose network for >30 seconds
- **Expected behavior**:
  - Host waits 30 seconds (grace period)
  - After timeout, `onPeerLeave` fires with `reason: 'timeout'`
  - Peer removed from host's list

### 6. Host Closes Room
- **Host side**: Click "Close Room" button
- **What it does**: Broadcasts room closing message to all clients
- **Expected behavior**:
  - All clients receive notification
  - No clients attempt reconnection
  - Room is destroyed

## Key Concepts

### Stable ID vs Physical ID
- **Stable ID**: Persists across reconnections, stored in localStorage
- **Physical ID**: Changes with each new WebRTC connection
- Host tracks the mapping between stable and physical IDs

### Grace Period
- When a peer disconnects, host starts a 30-second timeout
- If peer reconnects within timeout, they resume with same stable ID
- If timeout expires, peer is considered permanently gone

### Reconnection State
Client exposes reconnection state:
```javascript
client.reconnectionState.isReconnecting  // true during reconnection attempts
client.reconnectionState.attempt         // current attempt number
client.reconnectionState.stableId        // stable ID for this client
```

### Lifecycle Events

**Host events:**
- `onPeerJoin(peer)` - New peer joins (first time only)
- `onPeerDisconnected(peerId)` - Peer disconnected, grace period starts
- `onPeerReconnected(peerId)` - Peer reconnected within grace period
- `onPeerLeave(peerId, reason)` - Peer permanently left ('intentional' | 'timeout')

**Client events:**
- `onReconnecting(attempt)` - Reconnection attempt started
- `onReconnected()` - Successfully reconnected
- `onReconnectionFailed()` - Max retries exceeded

## Configuration

Reconnection options can be customized:

```javascript
const { room, client } = await createRoom('my-room', {
  reconnection: {
    timeout: 30000,                      // Grace period before timeout (ms)
    maxRetries: 10,                      // Max reconnection attempts
    backoff: 1000,                       // Initial backoff delay (ms), exponential
    persistAcrossRefresh: true,          // Store stable ID in localStorage
    healthCheckInterval: 15000,          // Ping interval (ms), null to disable
    healthCheckFailureThreshold: 2,      // Consecutive failures before disconnect
  }
})
```

### Health Check Feature

The reconnection layer includes automatic health checks:
- **Host-side**: Pings each client every 15 seconds (configurable)
- **Client-side**: Pings the host every 15 seconds (configurable)
- After 2 consecutive failures, the connection is considered dead and triggers reconnection
- Health checks automatically stop during reconnection attempts
- Set `healthCheckInterval: null` to disable health checks

## Implementation Notes

- Host cannot close themselves (use `room.close()` instead)
- Messages cannot be sent while reconnecting
- Event handlers are automatically rewired after reconnection
- Host also appears in their own `room.peers` map with their stable ID
