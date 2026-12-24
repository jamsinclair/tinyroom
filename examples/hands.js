import {defineRoom} from '../dist/index.js'
import {connect} from './connect.js'

const beats = {rock: 'scissors', paper: 'rock', scissors: 'paper'}
const emojis = {rock: '✊', paper: '✋', scissors: '✌️'}

const hands = defineRoom({
  name: 'tinyroom-hands',
  maxPlayers: 2,
  state: () => ({choices: {}, scores: {}, lastRound: null}),

  onJoin(room, player) {
    room.state.scores[player.id] = 0
  },

  onLeave(room, player) {
    delete room.state.scores[player.id]
    room.state.choices = {}
    room.state.lastRound = null
  },

  // Players learn that the other has chosen, but not what.
  view: ({choices, scores, lastRound}, player) => ({
    scores,
    lastRound,
    myChoice: choices[player.id] ?? null,
    waitingFor: Object.keys(scores).filter(id => !choices[id])
  }),

  messages: {
    choose({state, players}, player, choice) {
      if (!Object.hasOwn(beats, choice)) {
        return
      }

      state.choices[player.id] = choice

      if (Object.keys(state.choices).length < 2) {
        return
      }

      state.lastRound = state.choices
      state.choices = {}
      const [one, two] = [...players.keys()]
      const {[one]: first, [two]: second} = state.lastRound

      if (beats[first] === second) {
        state.scores[one]++
      } else if (beats[second] === first) {
        state.scores[two]++
      }
    }
  }
})

const room = await connect(hands)
const inviteEl = document.querySelector('#invite')
const resultEl = document.querySelector('#result')
const scoreEl = document.querySelector('#score')

const outcome = (mine, theirs) => {
  if (mine === theirs) {
    return 'It’s a draw'
  }

  return beats[mine] === theirs ? 'You win!' : 'You lose'
}

const show = ({scores, lastRound, myChoice, waitingFor}) => {
  const me = room.playerId
  const them = Object.keys(scores).find(id => id !== me)
  inviteEl.hidden = Boolean(them)

  if (!them) {
    resultEl.textContent = 'Waiting for someone to play against'
  } else if (myChoice) {
    resultEl.textContent = `You chose ${emojis[myChoice]}. Waiting for them`
  } else if (!waitingFor.includes(them)) {
    resultEl.textContent = 'They have chosen. Your turn'
  } else if (lastRound) {
    const mine = lastRound[me]
    const theirs = lastRound[them]
    resultEl.textContent = `You ${emojis[mine]} – ${emojis[theirs]} Them. ${outcome(mine, theirs)}`
  } else {
    resultEl.textContent = 'Choose one'
  }

  scoreEl.textContent = them ? `Score: ${scores[me]} – ${scores[them]}` : ''
}

show(room.state)
room.onChange(show)

for (const button of document.querySelectorAll('.choices button')) {
  button.addEventListener('click', () => room.send('choose', button.value))
}

const copyEl = document.querySelector('#copy')
const copyLink = async () => {
  await navigator.clipboard.writeText(location.href)
  copyEl.textContent = 'Copied!'
  setTimeout(() => (copyEl.textContent = 'Copy game link'), 2000)
}

copyEl.addEventListener('click', () => void copyLink())
