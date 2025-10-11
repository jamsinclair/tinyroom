import { joinRoom } from '../../src/room.js'

const joinForm = document.getElementById('join-form')
const roomView = document.getElementById('room-view')
const roomIdInput = document.getElementById('room-id-input')
const usernameInput = document.getElementById('username-input')
const joinBtn = document.getElementById('join-btn')
const statusEl = document.getElementById('status')
const roomIdEl = document.getElementById('room-id')
const peerIdEl = document.getElementById('peer-id')
const messagesEl = document.getElementById('messages')
const messageInput = document.getElementById('message-input')
const sendBtn = document.getElementById('send-btn')
const leaveBtn = document.getElementById('leave-btn')

let client = null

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

function updateStatus(text, connected = true) {
  statusEl.textContent = text
  statusEl.style.color = connected ? '#28a745' : '#dc3545'
}

joinBtn.addEventListener('click', async () => {
  const roomId = roomIdInput.value.trim()
  const username = usernameInput.value.trim()

  if (!roomId) {
    alert('Please enter a room ID')
    return
  }

  joinBtn.disabled = true
  joinBtn.textContent = 'Joining...'

  try {
    // Join room
    client = await joinRoom(roomId, {
      metadata: { username: username || 'Anonymous' }
    })

    console.log('Joined room successfully')
    console.log('Client ID:', client.id)

    // Update UI
    joinForm.style.display = 'none'
    roomView.style.display = 'block'
    roomIdEl.textContent = roomId
    peerIdEl.textContent = client.id
    updateStatus('Connected', true)

    addMessage('Successfully joined the room!', 'system')

    // Receive chat messages
    client.on('chat', (data) => {
      if (data.from === client.id) return // Ignore own messages
      const username = data.username || data.from
      addMessage(`${username}: ${data.text}`, 'received')
    })

    // Receive welcome message
    client.on('welcome', (data) => {
      addMessage(data.message, 'system')
    })

    // Handle connection close
    client.onClose((reason) => {
      console.log('Connection closed:', reason)
      updateStatus(`Disconnected: ${reason}`, false)
      addMessage(`Connection closed: ${reason}`, 'system')
      sendBtn.disabled = true
      leaveBtn.disabled = true
      messageInput.disabled = true
    })

    // Handle errors
    client.onError((error) => {
      console.error('Client error:', error)
      addMessage(`Error: ${error.message}`, 'system')
    })

    // Send message handler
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

    messageInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        sendBtn.click()
      }
    })

    // Leave room handler
    leaveBtn.addEventListener('click', () => {
      if (confirm('Are you sure you want to leave the room?')) {
        addMessage('Leaving room...', 'system')
        client.leave()
        leaveBtn.disabled = true
        sendBtn.disabled = true
        messageInput.disabled = true
        updateStatus('Left room', false)
      }
    })

  } catch (error) {
    console.error('Failed to join room:', error)
    alert(`Failed to join room: ${error.message}`)
    joinBtn.disabled = false
    joinBtn.textContent = 'Join Room'
  }
})
