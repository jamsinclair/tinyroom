// Only type checked: every @ts-expect-error has to be one.
import {createRoom, defineRoom, joinRoom, type RoomOf} from '../src/index.ts'

const game = defineRoom({
  name: 'types',
  state: () => ({
    players: {} as Record<string, {x: number; hand: string[]}>,
    round: 1
  }),
  events: {} as {boom: {x: number}},
  onJoin(room, player, data: {name: string}) {
    room.state.players[player.id] = {x: data.name.length, hand: []}
    // @ts-expect-error Not in the state
    room.state.nope = 1
  },
  view: (state, player) => ({
    round: state.round,
    hand: state.players[player.id]?.hand ?? []
  }),
  messages: {
    move(room, player, data: {dx: number}) {
      room.state.players[player.id]!.x += data.dx
      room.broadcast('boom', {x: 1}, {except: player})
      player.send('boom', {x: 1})
      // @ts-expect-error Not an event
      room.broadcast('bang', {x: 1})
      // @ts-expect-error Wrong data
      player.send('boom', {x: '1'})
    },
    jump(room) {
      room.state.round++
    }
  }
})

export const check = async (): Promise<void> => {
  const room = await joinRoom(game, 'id', {data: {name: 'Ann'}})
  room.send('move', {dx: 1})
  room.send('jump')
  room.on('boom', ({x}) => x.toFixed())
  room.state.hand[0]?.toUpperCase()
  // @ts-expect-error Hidden by the view
  room.state.players.toString()
  // @ts-expect-error Only the host can change the state
  room.state.round = 2
  // @ts-expect-error Data is missing
  room.send('move')
  // @ts-expect-error Wrong data
  room.send('move', {dx: '1'})
  // @ts-expect-error Not a message
  room.send('fly')
  // @ts-expect-error Not an event
  room.on('bang', () => {})
  // @ts-expect-error Wrong join data
  await joinRoom(game, 'id', {data: {name: 1}})

  const plain = defineRoom({name: 'plain', state: () => ({count: 0})})
  const other = await joinRoom(plain, 'id')
  other.state.count.toFixed()

  // @ts-expect-error Join data is missing
  await joinRoom(game, 'id')
  // @ts-expect-error Join data is missing
  await joinRoom(game, 'id', {storage: localStorage})
  // @ts-expect-error Join data is missing
  await createRoom(game)
  // @ts-expect-error Join data is missing
  await createRoom(game, {id: 'id'})
  await createRoom(game, {id: 'id', data: {name: 'Ann'}})
  await createRoom(plain, {storage: null})

  const lenient = defineRoom({
    name: 'lenient',
    state: () => ({name: ''}),
    onJoin(room, _player, data: {name: string} | undefined) {
      room.state.name = data?.name ?? 'Anonymous'
    }
  })
  await joinRoom(lenient, 'id')
  await joinRoom(lenient, 'id', {data: {name: 'Ann'}})
  // @ts-expect-error Wrong join data
  await joinRoom(lenient, 'id', {data: {name: 1}})

  const named: RoomOf<typeof game> = room
  const back: typeof room = named
  back.send('jump')
  named.on('boom', ({x}) => x.toFixed())
  // @ts-expect-error Hidden by the view
  named.state.players.toString()
  // @ts-expect-error Wrong data
  named.send('move', {dx: '1'})
  const namedPlain: RoomOf<typeof plain> = other
  namedPlain.state.count.toFixed()
  // @ts-expect-error Another room
  const wrong: RoomOf<typeof plain> = room
  wrong.leave()
}
