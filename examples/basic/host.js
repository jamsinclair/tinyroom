import { createRoom } from '../../src/room.js'

const roomIdEl = document.getElementById('room-id')
const peersEl = document.getElementById('peers')
const noPeersEl = document.getElementById('no-peers')
const messagesEl = document.getElementById('messages')
const messageInput = document.getElementById('message-input')
const sendBtn = document.getElementById('send-btn')
const closeRoomBtn = document.getElementById('close-room-btn')

function addMessage(text, type = 'system') {
  const div = document.createElement('div')
  div.style.padding = '5px'
  div.style.borderBottom = '1px solid #eee'

  if (type === 'system') {
    div.style.color = '#666'
    div.style.fontStyle = 'italic'
  } else if (type === 'sent') {
    div.style.color = '#007bff'
  } else if (type === 'received') {
    div.style.color = '#28a745'
  }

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

function addPeerElement(peerId, metadata, isHost = false) {
  const div = document.createElement('div')
  div.id = `peer-${peerId}`
  div.style.border = '1px solid #ccc'
  div.style.padding = '10px'
  div.style.marginBottom = '10px'
  div.style.backgroundColor = isHost ? '#e7f3ff' : '#f9f9f9'

  const info = document.createElement('div')
  info.innerHTML = `
    <strong>${isHost ? 'You (Host)' : metadata?.username || 'Client'}</strong><br>
    ID: ${peerId}
  `
  div.appendChild(info)

  if (!isHost) {
    const kickBtn = document.createElement('button')
    kickBtn.textContent = 'Kick'
    kickBtn.style.marginTop = '5px'
    kickBtn.style.backgroundColor = '#dc3545'
    kickBtn.style.color = 'white'
    kickBtn.onclick = () => {
      const peer = Array.from(room.peers.values()).find(p => p.id === peerId)
      if (peer) {
        addMessage(`Kicked ${peerId}`, 'system')
        // Access the close method from the peer object stored in onPeerJoin
        const peerHandle = peerHandles.get(peerId)
        if (peerHandle) {
          peerHandle.close('You have been kicked')
        }
      }
    }
    div.appendChild(kickBtn)
  }

  peersEl.appendChild(div)
}

function removePeerElement(peerId) {
  const el = document.getElementById(`peer-${peerId}`)
  if (el) {
    el.remove()
  }
}

// Store peer handles for kick functionality
const peerHandles = new Map()

// Generate random room ID
const roomId = `room-${Math.random().toString(36).substring(2, 9)}`

// Create room
const { room, client } = await createRoom(roomId, {
  metadata: { username: 'Host' },
})

roomIdEl.textContent = room.id
addMessage('Room created successfully', 'system')
addMessage('Share the Room ID with others to let them join', 'system')

// Handle peer join
room.onPeerJoin(peer => {
  console.log('Peer joined:', peer.id, 'isHost:', peer.isHost)

  if (peer.isHost) {
    addMessage('You joined as host', 'system')
    addPeerElement(peer.id, peer.metadata, true)
  } else {
    addMessage(
      `${peer.metadata?.username || peer.id} joined the room`,
      'system'
    )
    addPeerElement(peer.id, peer.metadata, false)
    peerHandles.set(peer.id, peer)

    // Send welcome message to new peer
    room.sendToPeer('welcome', { message: 'Welcome to the room!' }, peer.id)
  }

  updatePeerList()
})

// Handle peer leave
room.onPeerLeave(peerId => {
  console.log('Peer left:', peerId)
  addMessage(`${peerId} left the room`, 'system')
  removePeerElement(peerId)
  peerHandles.delete(peerId)
  updatePeerList()
})

// Receive messages from clients (as host/room manager)
room.on('chat', (data, fromId) => {
  console.log('Received chat from:', fromId, data)

  const peer = room.peers.get(fromId)
  const username = peer?.metadata?.username || fromId

  // Relay to all clients (including sender)
  room.broadcast('chat', {
    from: fromId,
    username: username,
    text: data.text,
    timestamp: Date.now(),
  })
})

// Receive messages as a client (broadcasts from host)
client.on('chat', data => {
  const peer = room.peers.get(data.from)
  const name = peer?.metadata?.username || data.from
  addMessage(`${name}: ${data.text}`, 'received')
})

client.on('welcome', data => {
  addMessage(data.message, 'system')
})

// Send message as client
sendBtn.addEventListener('click', async () => {
  const text = messageInput.value.trim()
  if (!text) return

  try {
    // Host sends via client interface (triggers room.on('chat'))
    await client.send('chat', { text })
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
      addMessage('Room closed successfully', 'system')
      closeRoomBtn.disabled = true
      sendBtn.disabled = true
      messageInput.disabled = true
    } catch (error) {
      addMessage(`Failed to close room: ${error.message}`, 'system')
    }
  }
})
