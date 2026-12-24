# TinyRoom 🏠

[![npm version](https://img.shields.io/npm/v/tinyroom.svg)](https://www.npmjs.com/package/tinyroom)
[![license](https://img.shields.io/npm/l/tinyroom.svg)](LICENSE.md)

Multiplayer rooms for the browser, without a game server. One player's tab runs
the room, and everyone else connects to it over WebRTC.

Suits real-time multiplayer games or apps that benefit from a Host-authoritative
architecture.

- **Host-authoritative** - The host has the final say, as a real hosted server
  would
- **State that syncs itself** - Change a plain object, and everyone gets the
  difference
- **Survives bad connections** - Players keep their place when they lose
  connection or refresh. Even the host can refresh
- **Typed end to end** - Inferred from your room, with nothing to generate
- **Tiny** - ~8 KB minified + gzipped, including
  [TinyPeer](https://github.com/jamsinclair/tinypeer), its only dependency

## Installation

```sh
npm install tinyroom
```

## Quick start

Follow the concept of writing the room logic once, and then connecting to it
from different clients. The first client will act as the host and everyone else
will join it.

```ts
import {createRoom, defineRoom, joinRoom} from 'tinyroom'

const game = defineRoom({
  name: 'my-game',

  state: () => ({
    players: {} as Record<string, {name: string; x: number}>
  }),

  // From here on, everything runs on the host
  onJoin(room, player, data: {name: string}) {
    room.state.players[player.id] = {name: data.name, x: 0}
  },

  onLeave(room, player) {
    delete room.state.players[player.id]
  },

  messages: {
    move(room, player, dx: number) {
      room.state.players[player.id]!.x += Math.sign(dx)
    }
  }
})

// Whoever creates the room is the host. Others join with its ID
const id = location.hash.slice(1)
const room = id
  ? await joinRoom(game, id, {data: {name: 'Bob'}})
  : await createRoom(game, {data: {name: 'Alice'}})
location.hash = room.id // To share, and to come back after a refresh

room.onChange(state => console.log(state.players))
room.send('move', 1)
```

That's all there is to it. To invite others, share the page's address. The host
is also a player, and uses the same `room` as everyone else.

There are two complete games in [`examples/`](examples/):

```sh
pnpm install
pnpm examples
```

## Guide

### Creating and joining

```ts
const room = await createRoom(game, {data: {name: 'Alice'}})
console.log(room.id) // For example: K7QMX

const room = await joinRoom(game, 'K7QMX', {data: {name: 'Bob'}})
```

`createRoom()` makes up a short code, unless you pass an `id`. Share it as is,
or in a link. Upper and lower case are the same, so `k7qmx` works too.

To have a room with a fixed ID, where the first to arrive becomes the host, try
to join it first:

```ts
const data = {name: 'Alice'}
const room = await joinRoom(game, 'lobby', {data}).catch(error => {
  if (error.code === 'not-found') {
    return createRoom(game, {id: 'lobby', data})
  }
  throw error
})
```

The first to arrive waits a few seconds, while the server confirms that nobody
is there.

### Refreshing the page

Call `joinRoom()` with the same ID after a refresh. Players get their place
back, with the same `player.id`, and `onJoin` does not run again. The host
becomes the host again, and the game continues. So keep the ID in the URL, or
anywhere else that survives a refresh.

The host may be refreshing too, so returning players keep trying for up to 10
seconds. After that `joinRoom()` rejects, but your place is not forgotten, so
calling it again may work. Hosts get their ID back too, unless someone else has
taken it.

If your place was given away, you join as a new player, so always pass the
`data` that `onJoin` needs. The same goes for those who left, were kicked, or
were in a room that the host closed. `createRoom()` always makes a new room.

What this needs is kept in `sessionStorage`, saved when the page is hidden or
closed, as phones may discard background tabs. Pass your own `storage` to keep
it elsewhere, or `null` to not keep it at all:

```ts
const storage = localStorage // Also survives closing the tab
const room = await joinRoom(game, id, {data: {name: 'Bob'}, storage})
```

Anything with a synchronous `getItem`, `setItem` and `removeItem` works. Keep it
private: it holds the secret that proves who you are and, for hosts, the whole
state. With storage that tabs share, such as `localStorage`, a second tab that
opens the same room may take over the first one's place.

Only open a host's session in one tab at a time. Two would both run the room,
and compete for its ID.

### State

`room.state` is any JSON value. On the host, hooks change it directly. Changes
go out 20 times per second by default.

Players get a read-only copy. Parts that didn't change stay the same objects, so
you can compare them to see what did:

```ts
room.onChange((state, previous) => {
  if (state.players !== previous.players) {
    drawPlayers(state.players)
  }
})
```

It also means that React needs no bindings:

```ts
const state = useSyncExternalStore(room.onChange, () => room.state)
```

`Date`, `Map`, `undefined` and binary data don't survive the trip. Keep big
things that rarely change out of the state too, as all of it is compared each
time.

### Secrets

By default everyone receives the whole state, and can read it in their dev
tools. Use `view` to pick what each player gets:

```ts
const cards = defineRoom({
  name: 'cards',
  state: () => ({
    deck: shuffle(),
    hands: {} as Record<string, string[]>
  }),
  view: (state, player) => ({
    cardsLeft: state.deck.length,
    myHand: state.hands[player.id] ?? []
  })
})
```

`room.state` then has the type that `view` returns. The host's own `room` gets a
view too, but a determined host can always look. It's their computer.

This can also help make state updates smaller and faster, as only the parts of
the state that each player can see need to be sent to them.

> [!IMPORTANT]
> The host will always see the full state and can potentially cheat, that is the
> nature of host-run games.

### Messages

Players send messages to the host, which handles them in `messages`. The host
can send some back, for things that happen once, such as sounds:

```ts
const game = defineRoom({
  // ...
  events: {} as {explosion: {x: number; y: number}}, // Only for TypeScript
  messages: {
    fire(room, player, {x, y}: {x: number; y: number}) {
      room.broadcast('explosion', {x, y})
    }
  }
})

room.on('explosion', ({x, y}) => boom(x, y))
```

- Send any JSON value, or an `ArrayBuffer` or typed array, which arrives as a
  `Uint8Array`.
- A message can be up to 1 MiB, and so can the `data` for `onJoin`. Sending more
  throws a `TypeError`, so split it up. On a slow connection, a big message
  would hold up everything else until the connection seems lost.
- A message arrives after the state changes that were made along with it.
- Messages are lost while a player is disconnected. If it matters later, put it
  in the state.
- They are also lost if there is no handler yet. Call `room.on()` right after
  joining, before you wait for anything else, such as loading images.

> [!IMPORTANT]
> Types say what your own code sends, not what a cheater sends. Check the data
> before you use it. If a handler throws, the error is logged and the room
> carries on.

### Connections

Players who lose their connection reconnect by themselves, with the same
`player.id`. Use the status to let them know:

```ts
room.onStatusChange((status, error) => {
  // 'connected', 'reconnecting' or 'closed'
  banner.textContent = error?.message ?? status
})
```

They keep trying until they are back, the host has given their place away, or
you call `leave()`. When to give up is up to you. Offer a button, or set a
timer:

```ts
let giveUp: ReturnType<typeof setTimeout> | undefined

room.onStatusChange(status => {
  clearTimeout(giveUp)
  if (status === 'reconnecting') {
    giveUp = setTimeout(() => room.leave(), 60_000)
  }
})
```

The host keeps their place for 30 seconds, or `reconnectMs`. You can show who's
away:

```ts
onConnectionChange(room, player) {
  room.state.players[player.id]!.isAway = !player.isConnected
}
```

This also runs each time a player refreshes the page, so don't end their turn or
the game right away. `onLeave` runs once they are gone for good.

If the host itself loses its network, it sees everyone drop, and gives places
away after `reconnectMs` as usual. Its own status stays `'connected'`.

If the host leaves for good, the room is gone.

### Turning people away

Call `kick()` in `onJoin`, and their `joinRoom()` rejects with your reason:

```ts
onJoin(room, player, data: {password: string}) {
  if (data.password !== 'swordfish') {
    player.kick('Wrong password')
    return
  }
  // ...
}
```

Do this before you change the state. `onLeave` does not run for players who were
never in, so nothing would clean up after them. The same goes for when `onJoin`
throws, which refuses them too.

### Game loops

Ticks are optional. If things only happen when players act, `messages` are all
you need, and changes to the state are sent either way. Add `onTick` for things
that happen by themselves, such as physics or time limits.

Prefer it to `setTimeout()` for anything that matters. Browsers can delay timers
while the host looks at another tab, and a refresh loses them. Count down in
`onTick` instead:

```ts
defineRoom({
  // ...
  state: () => ({secondsLeft: 60}),
  view: state => ({secondsLeft: Math.ceil(state.secondsLeft)}),
  onTick(room, seconds) {
    room.state.secondsLeft = Math.max(0, room.state.secondsLeft - seconds)
  }
})
```

Rounding it in `view` sends it once a second, instead of with every update.
Don't share the time at which something ends: clocks differ between devices, and
keep running while the host is away.

Physics can take smaller steps than you send:

```ts
defineRoom({
  // ...
  tickRate: 60, // Simulate in small steps
  sendRate: 20, // But save bandwidth
  onTick(room, seconds) {
    room.state.ball.x += room.state.ball.speed * seconds
  }
})
```

Every tick covers the same amount of time, so physics don't depend on how fast
the host's computer is. After a delay, the host catches up on at most a quarter
of a second.

This keeps its pace while the host looks at another tab. A phone that locks or a
laptop that sleeps does pause the room.

Move things smoothly towards their latest position when you draw them, as there
are fewer updates than frames. The [coins example](examples/coins.js) shows how.

### A host that doesn't play

For a shared screen with phones as controllers, or a room hosted by Node, leave
the host out of the game:

```ts
onJoin(room, player) {
  if (player.isHost) {
    return
  }
  // ...
}
```

They still count towards `maxPlayers`.

### Node.js support and hosted games

In Node 22 or later, bring your own `RTCPeerConnection`, for example from
[werift](https://github.com/shinyoshiaki/werift-webrtc):

```ts
import {RTCPeerConnection} from 'werift'

await createRoom(game, {id: 'lobby', rtcPolyfill: RTCPeerConnection})
```

Node hosts keep nothing by default. With a `storage` that writes to disk, the
room is saved every second. Join it first, as in the
[fixed ID recipe](#creating-and-joining), passing `storage` to both calls, and
it continues after a restart.

### Naming the types

To pass a room around in TypeScript, get its type from the definition:

```ts
import type {RoomOf} from 'tinyroom'

const drawBoard = (room: RoomOf<typeof game>) => {
  // ...
}
```

## API

### `defineRoom(definition)`

| Option               | Default  |                                                          |
| -------------------- | -------- | -------------------------------------------------------- |
| `name`               | Required | Keeps your room IDs apart from those of other apps       |
| `state`              | Required | Returns the initial state                                |
| `view`               |          | `(state, player)`. Returns what a player gets to see     |
| `messages`           |          | Handlers, as `(room, player, data)`                      |
| `events`             |          | The type of what the host sends                          |
| `onJoin`             |          | `(room, player, data)`                                   |
| `onConnectionChange` |          | `(room, player)`. Lost connection, or came back          |
| `onLeave`            |          | `(room, player)`. Left, was kicked or stayed away        |
| `onTick`             |          | `(room, seconds)`. Always gets `1 / tickRate`            |
| `tickRate`           | `20`     | How often to run `onTick`, per second                    |
| `sendRate`           | `20`     | How often to send changes to the state, per second       |
| `maxPlayers`         | No limit | Includes the host and players who may still come back    |
| `reconnectMs`        | `30_000` | How long to keep a place for players who lose connection |

Hooks get the host's side of the room:

- `room.state` - Yours to change, or replace
- `room.players` - A `Map` of players by ID
- `room.broadcast(type, data, {except}?)` - Send to everyone, or all but one
- `room.id`

And a player:

- `player.id`, `player.isHost`, `player.isConnected`, `player.ping`
- `player.send(type, data)`
- `player.kick(reason?)`

### `createRoom` and `joinRoom`

```ts
createRoom(definition, options?): Promise<Room>
joinRoom(definition, id, options?): Promise<Room>
```

- `data` - Any JSON value, for `onJoin`. Required if its type there is, unless
  that includes `undefined`
- `id` - For `createRoom()`, the ID to use
- `storage` - Where to keep what brings you back after a refresh. Default:
  `sessionStorage`, or `null` in Node
- `server`, `key`, `rtcConfig`, `rtcPolyfill` - See
  [TinyPeer](https://github.com/jamsinclair/tinypeer#createpeeroptions-promisepeer).
  By default you get the public PeerJS server

### `Room`

- `id`, `playerId`, `isHost`
- `state` - The latest state, or your view of it
- `status` - `'connected'`, `'reconnecting'` or `'closed'`
- `ping` - Round trip to the host in milliseconds
- `send(type, data)` - Send to the host
- `on(type, handler)` - Handle a message from the host
- `onChange(handler)` - Gets the new and the previous state
- `onStatusChange(handler)` - Gets the status, and an error if there was one
- `leave()` - Give up your place. For the host, this closes the room

The `on...` methods return a function that removes the handler.

### Errors

Joining rejects with a `RoomError`, and `onStatusChange` gets one if the room
closes on you. It has a `code`:

| Code          | Meaning                                                      |
| ------------- | ------------------------------------------------------------ |
| `not-found`   | There is no room with this ID                                |
| `taken`       | There already is a room with this ID                         |
| `full`        | The room has reached `maxPlayers`                            |
| `kicked`      | The host removed or refused you. The `message` is the reason |
| `closed`      | The host closed the room                                     |
| `expired`     | The host gave your place away, or it was continued elsewhere |
| `unreachable` | Could not reach the server or the host. See `cause`          |

## Good to know

- **Trust:** the host decides everything, and can cheat. That's fine among
  friends, but not for prizes.
- **Size:** the host sends everything to everyone, so their upload speed is the
  limit. Think of tens of players, not hundreds.
- **Fast action:** messages are reliable and in order, so a lost packet delays
  the ones behind it. There is no prediction or lag compensation.
- **Voice and video:** use
  [TinyPeer](https://github.com/jamsinclair/tinypeer#video-call) alongside.
- **Versions:** the host's version of your code runs the room. Players with an
  older page may not match it, so consider a version number.

## TinyRoom or Trystero?

[Trystero](https://github.com/dmotz/trystero) also makes multiplayer rooms over
WebRTC, without a game server. The difference is who's in charge:

- **TinyRoom** - The host runs the room. Great for games that need a referee,
  with turns, scores, physics or hidden cards.
- **Trystero** - Everyone is equal, and the room can outlive whoever started it.
  Great for distributed apps and games, such as collaborative whiteboards, watch
  parties, and voice or video chat.

You can build a host-run game on Trystero too, with `roles()` and actions. You
would then write the game loop, the checks and the per-player views yourself.

TinyRoom at ~8 KB gzipped. Trystero does more, and starts at
[around 42 KB](https://github.com/dmotz/trystero/blob/main/docs/signaling.md#bundle-sizes)
with Brotli.

## Development

```sh
pnpm install
pnpm exec playwright install chromium firefox
pnpm verify
```

## License

MIT

## Acknowledgements

Inspired by:

- [Colyseus](https://github.com/colyseus/colyseus)
- [PeerJS](https://peerjs.com/)
- [Trystero](https://github.com/dmotz/trystero)
