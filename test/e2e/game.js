import {defineRoom} from '../../dist/index.js'

export const game = defineRoom({
  name: 'e2e',
  maxPlayers: 2,
  state: () => ({
    players:
      /** @type {Record<string, {name: string, online: boolean}>} */ ({}),
    count: 0,
    ticks: 0
  }),
  onJoin(room, player, /** @type {string} */ name) {
    room.state.players[player.id] = {name, online: true}
  },
  onConnectionChange(room, player) {
    room.state.players[player.id].online = player.isConnected
  },
  onLeave(room, player) {
    delete room.state.players[player.id]
  },
  onTick(room) {
    room.state.ticks++
  },
  messages: {
    add(room, _player, /** @type {number} */ amount) {
      room.state.count += amount
    },
    echo(_room, player, /** @type {unknown} */ data) {
      player.send('echo', data)
    }
  }
})
