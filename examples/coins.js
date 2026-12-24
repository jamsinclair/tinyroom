import {defineRoom} from '../dist/index.js'
import {connect} from './connect.js'

const width = 640
const height = 400
const speed = 200
const reach = 18

const randomSpot = () => ({
  x: 20 + Math.random() * (width - 40),
  y: 20 + Math.random() * (height - 40)
})

const coins = defineRoom({
  name: 'tinyroom-coins',
  maxPlayers: 8,
  tickRate: 60,
  state: () => ({players: {}, coin: randomSpot()}),

  onJoin(room, player) {
    room.state.players[player.id] = {
      ...randomSpot(),
      dx: 0,
      dy: 0,
      hue: Math.floor(Math.random() * 360),
      score: 0,
      isAway: false
    }
  },

  onConnectionChange(room, player) {
    // Stand still until they steer again.
    Object.assign(room.state.players[player.id], {
      isAway: !player.isConnected,
      dx: 0,
      dy: 0
    })
  },

  onLeave(room, player) {
    delete room.state.players[player.id]
  },

  onTick({state}, seconds) {
    for (const player of Object.values(state.players)) {
      player.x += player.dx * speed * seconds
      player.y += player.dy * speed * seconds
      player.x = Math.min(Math.max(player.x, 0), width)
      player.y = Math.min(Math.max(player.y, 0), height)

      if (
        Math.hypot(player.x - state.coin.x, player.y - state.coin.y) < reach
      ) {
        player.score++
        state.coin = randomSpot()
      }
    }
  },

  messages: {
    // Players say where they want to go. How fast is up to the host.
    steer(room, player, {dx, dy}) {
      const length = Math.hypot(dx, dy)

      if (Number.isFinite(length)) {
        const scale = Math.max(length, 1)
        Object.assign(room.state.players[player.id], {
          dx: dx / scale,
          dy: dy / scale
        })
      }
    }
  }
})

const room = await connect(coins)
const canvas = document.querySelector('canvas')
const context = canvas.getContext('2d')
const shown = new Map()

const draw = () => {
  context.clearRect(0, 0, width, height)
  context.fillStyle = 'goldenrod'
  context.beginPath()
  context.arc(room.state.coin.x, room.state.coin.y, 8, 0, 7)
  context.fill()

  for (const [id, player] of Object.entries(room.state.players)) {
    // Glide towards the latest position, as there are fewer updates than frames.
    const spot = shown.get(id) ?? {x: player.x, y: player.y}
    spot.x += (player.x - spot.x) * 0.3
    spot.y += (player.y - spot.y) * 0.3
    shown.set(id, spot)

    context.globalAlpha = player.isAway ? 0.3 : 1
    context.fillStyle = `hsl(${player.hue} 70% 50%)`
    context.beginPath()
    context.arc(spot.x, spot.y, 12, 0, 7)
    context.fill()
    context.textAlign = 'center'
    context.font = '14px system-ui'
    context.fillText(
      `${id === room.playerId ? 'You: ' : ''}${player.score}`,
      spot.x,
      spot.y - 18
    )
    context.globalAlpha = 1
  }

  requestAnimationFrame(draw)
}

draw()

const pressed = new Set()
const isDown = key => Number(pressed.has(key))

const steer = () =>
  room.send('steer', {
    dx: isDown('ArrowRight') - isDown('ArrowLeft'),
    dy: isDown('ArrowDown') - isDown('ArrowUp')
  })

addEventListener('keydown', event => {
  if (event.key.startsWith('Arrow') && !event.repeat) {
    event.preventDefault()
    pressed.add(event.key)
    steer()
  }
})

addEventListener('keyup', event => {
  if (pressed.delete(event.key)) {
    steer()
  }
})

canvas.addEventListener('pointermove', event => {
  const me = room.state.players[room.playerId]
  const scale = width / canvas.clientWidth
  room.send('steer', {
    dx: (event.offsetX * scale - me.x) / 50,
    dy: (event.offsetY * scale - me.y) / 50
  })
})

canvas.addEventListener('pointerleave', steer)
