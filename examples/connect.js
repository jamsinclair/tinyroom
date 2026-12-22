import {createRoom, joinRoom} from '../dist/index.js'

/** Joins the room in the address bar, or creates one to share the link of. */
export const connect = async (definition, data) => {
  const statusEl = document.querySelector('#status')
  const id = location.hash.slice(1)
  // `pnpm examples` runs a signaling server next to the files.
  const server = `${location.origin}/peerjs`

  // After a refresh, this brings us back to our place, or to hosting.
  const enter = () =>
    id
      ? joinRoom(definition, id, {data, server})
      : createRoom(definition, {data, server})

  const room = await enter().catch(error => {
    // These can pass, and what we need to get our place back is kept.
    const canRetry = ['not-found', 'unreachable', 'taken'].includes(error.code)
    statusEl.textContent = `${error.message}${canRetry ? '. Refresh the page to try again' : ''}`
    throw error
  })
  location.hash = room.id

  const showStatus = (status, error) => {
    statusEl.textContent = error
      ? error.message
      : `Room ${room.id}: ${status}${room.isHost ? ', and you are the host' : ''}`
  }

  showStatus(room.status)
  room.onStatusChange(showStatus)
  return room
}
