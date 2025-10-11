import { createRoom } from '../../src/reconnect.js'

const roomIdEl = document.getElementById('room-id')
const stableIdEl = document.getElementById('stable-id')
const peersEl = document.getElementById('peers')
const noPeersEl = document.getElementById('no-peers')
const messagesEl = document.getElementById('messages')
const messageInput = document.getElementById('message-input')
const sendBtn = document.getElementById('send-btn')
const closeRoomBtn = document.getElementById('close-room-btn')

const peerElements = new Map()

function addMessage(text, type = 'system') {
  const div = document.createElement('div')
  div.className = `message ${type}`
  div.textContent = `[${new Date().toLocaleTimeString()}] ${text}`
  messagesEl.appendChild(div)
  messagesEl.scrollTop = messagesEl.scrollHeight
}

function updatePeerList() {
  if (room.peers.size <= 1) {
    noPeersEl.style.display = 'block'
  } else {
    noPeersEl.style.display = 'none'
  }
}

function createPeerElement(peerId, metadata, isHost = false) {
  const div = document.createElement('div')
  div.className = isHost ? 'peer host' : 'peer'
  div.id = `peer-${peerId}`

  const info = document.createElement('div')
  info.innerHTML = `
    <strong>${isHost ? 'You (Host)' : 'Client'}</strong><br>
    Stable ID: ${peerId}<br>
    ${metadata?.username ? `Username: ${metadata.username}<br>` : ''}
  `
  div.appendChild(info)

  if (!isHost) {
    const actions = document.createElement('div')
    actions.className = 'peer-actions'

    const simulateDisconnectBtn = document.createElement('button')
    simulateDisconnectBtn.className = 'warning'
    simulateDisconnectBtn.textContent = 'Simulate Disconnect (allows reconnect)'
    simulateDisconnectBtn.onclick = () => {
      const peerHandle = peerHandles.get(peerId)
      if (peerHandle) {
        addMessage(`Simulating disconnect for ${peerId}`, 'system')
        peerHandle.close(undefined, true)
      }
    }

    const kickBtn = document.createElement('button')
    kickBtn.className = 'danger'
    kickBtn.textContent = 'Kick (blocks reconnect)'
    kickBtn.onclick = () => {
      const peerHandle = peerHandles.get(peerId)
      if (peerHandle) {
        addMessage(`Kicking ${peerId}`, 'system')
        peerHandle.close('You have been kicked by the host')
      }
    }

    actions.appendChild(simulateDisconnectBtn)
    actions.appendChild(kickBtn)
    div.appendChild(actions)
  }

  return div
}

function updatePeerElement(peerId, status) {
  const el = document.getElementById(`peer-${peerId}`)
  if (el) {
    if (status === 'disconnected') {
      el.classList.add('disconnected')
      const info = el.querySelector('div')
      if (!info.querySelector('.status-text')) {
        const statusText = document.createElement('div')
        statusText.className = 'status-text'
        statusText.style.color = '#856404'
        statusText.style.fontWeight = 'bold'
        statusText.textContent = 'DISCONNECTED - Waiting for reconnect..'
        info.appendChild(statusText)
      }
    } else if (status === 'reconnected') {
      el.classList.remove('disconnected')
      const statusText = el.querySelector('.status-text')
      if (statusText) {
        statusText.remove()
      }
    }
  }
}

function removePeerElement(peerId) {
  const el = document.getElementById(`peer-${peerId}`)
  if (el) {
    el.remove()
  }
  peerElements.delete(peerId)
}

// Store peer handles for disconnect buttons
const peerHandles = new Map()

// Generate random room ID
const roomId = `room-${Math.random().toString(36).substring(2, 9)}`

// Create room with reconnection enabled
const { room, client } = await createRoom(roomId, {
  metadata: { username: 'Host' },
  reconnection: {
    maxRetries: 10,
    backoff: 1000,
    persistAcrossRefresh: true,
  },
})

console.log('healthCheckInterval:', room.reconnectionState.healthCheckInterval)

roomIdEl.textContent = room.id
stableIdEl.textContent = room.reconnectionState.stableId

addMessage('Room created successfully', 'system')

// Handle peer join
room.onPeerJoin(peer => {
  console.log('Peer joined:', peer.id, 'isHost:', peer.isHost)

  if (peer.isHost) {
    addMessage('You joined as host', 'system')
    const el = createPeerElement(peer.id, peer.metadata, true)
    peersEl.appendChild(el)
    peerElements.set(peer.id, el)
  } else {
    const username = peer.metadata?.username || peer.id
    addMessage(`${username} joined the room`, 'system')
    const el = createPeerElement(peer.id, peer.metadata, false)
    peersEl.appendChild(el)
    peerElements.set(peer.id, el)
    peerHandles.set(peer.id, peer)

    // Send welcome message to new peer
    room.sendToPeer('welcome', { message: 'Welcome to the room!' }, peer.id)
  }

  updatePeerList()
})

// Handle peer disconnect
room.onPeerDisconnected(peerId => {
  console.log('[Host] Peer disconnected:', peerId)
  console.log('[Host] Waiting for reconnect..')
  addMessage(`${peerId} disconnected - waiting for reconnect..`, 'system')
  updatePeerElement(peerId, 'disconnected')
})

// Handle peer reconnect
room.onPeerReconnected(peerId => {
  console.log('[Host] Peer reconnected:', peerId)
  addMessage(`${peerId} reconnected successfully!`, 'system')
  updatePeerElement(peerId, 'reconnected')

  // Send current state to reconnected peer
  room.sendToPeer('sync', { message: 'You have been reconnected!' }, peerId)
})

// Handle peer leave
room.onPeerLeave((peerId, reason) => {
  console.log('Peer left:', peerId, 'reason:', reason)

  if (reason === 'intentional') {
    addMessage(`${peerId} left the room`, 'system')
  } else if (reason === 'timeout') {
    addMessage(`${peerId} timed out and left the room`, 'system')
  }

  removePeerElement(peerId)
  peerHandles.delete(peerId)
  updatePeerList()
})

// Receive messages from clients
room.on('chat', (data, fromId) => {
  console.log('Received chat from:', fromId, data)

  const peer = room.peers.get(fromId)
  const username = peer?.metadata?.username || fromId

  // Relay to all clients
  room.broadcast('chat', { from: fromId, username: username, text: data.text })
})

// Receive messages as a client (broadcasts)
client.on('chat', data => {
  addMessage(`${data.from}: ${data.text}`, 'received')
})

client.on('welcome', data => {
  addMessage(data.message, 'system')
})

client.on('sync', data => {
  addMessage(data.message, 'system')
})

// Send message as client
sendBtn.addEventListener('click', async () => {
  const text = messageInput.value.trim()
  if (!text) return

  try {
    await client.send('chat', { text })
    addMessage(`You: ${text}`, 'sent')
    messageInput.value = ''
  } catch (error) {
    addMessage(`Failed to send message: ${error.message}`, 'system')
  }
})

messageInput.addEventListener('keypress', e => {
  if (e.key === 'Enter') {
    sendBtn.click()
  }
})

// Close room
closeRoomBtn.addEventListener('click', async () => {
  if (
    confirm(
      'Are you sure you want to close the room? All clients will be disconnected.'
    )
  ) {
    try {
      addMessage('Closing room...', 'system')
      await room.close()
      addMessage('Room closed successfully. All clients notified.', 'system')
      closeRoomBtn.disabled = true
      sendBtn.disabled = true
    } catch (error) {
      addMessage(`Failed to close room: ${error.message}`, 'system')
      console.error('Error closing room:', error)
    }
  }
})
