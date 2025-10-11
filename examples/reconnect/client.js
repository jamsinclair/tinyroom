import { joinRoom } from '../../src/reconnect.js'

const joinForm = document.getElementById('join-form')
const roomView = document.getElementById('room-view')
const roomIdInput = document.getElementById('room-id-input')
const usernameInput = document.getElementById('username-input')
const joinBtn = document.getElementById('join-btn')
const statusEl = document.getElementById('status')
const roomIdEl = document.getElementById('room-id')
const stableIdEl = document.getElementById('stable-id')
const physicalIdEl = document.getElementById('physical-id')
const messagesEl = document.getElementById('messages')
const messageInput = document.getElementById('message-input')
const sendBtn = document.getElementById('send-btn')
const leaveBtn = document.getElementById('leave-btn')

let client = null

function addMessage(text, type = 'system') {
  const div = document.createElement('div')
  div.className = `message ${type}`
  div.textContent = `[${new Date().toLocaleTimeString()}] ${text}`
  messagesEl.appendChild(div)
  messagesEl.scrollTop = messagesEl.scrollHeight
}

function updateStatus(status, text) {
  statusEl.className = `status ${status}`
  statusEl.textContent = text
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
    // Join room with reconnection enabled
    client = await joinRoom(roomId, {
      metadata: { username: username || 'Anonymous' },
      reconnection: {
        timeout: 30000,
        maxRetries: 10,
        backoff: 1000,
        persistAcrossRefresh: true,
      },
    })

    console.log('Joined room successfully')
    console.log('Client ID:', client.id)
    console.log('Stable ID:', client.reconnectionState.stableId)

    // Update UI
    joinForm.style.display = 'none'
    roomView.style.display = 'block'
    roomIdEl.textContent = roomId
    stableIdEl.textContent = client.reconnectionState.stableId
    physicalIdEl.textContent = client.id
    updateStatus('connected', 'Connected')

    addMessage('Successfully joined the room!', 'system')

    // Setup reconnection handlers
    client.onReconnecting(attempt => {
      console.log(
        `[Reconnection] Attempt ${attempt}/${client.reconnectionState.maxRetries || 10}`
      )
      updateStatus('reconnecting', `Reconnecting... (attempt ${attempt})`)
      addMessage(`Attempting to reconnect... (attempt ${attempt})`, 'system')
      sendBtn.disabled = true
    })

    client.onReconnected(() => {
      console.log('[Reconnection] Successfully reconnected!')
      console.log('[Reconnection] New physical ID:', client.id)
      updateStatus('connected', 'Connected (Reconnected)')
      physicalIdEl.textContent = client.id
      addMessage('Successfully reconnected to the room!', 'system')
      sendBtn.disabled = false
    })

    client.onReconnectionFailed(() => {
      console.error('[Reconnection] All reconnection attempts failed')
      updateStatus('disconnected', 'Disconnected - Reconnection Failed')
      addMessage(
        'Failed to reconnect after multiple attempts. Please refresh the page.',
        'system'
      )
      sendBtn.disabled = true
      leaveBtn.disabled = true
    })

    // Receive chat messages
    client.on('chat', data => {
      if (data.from === client.id) return // Ignore own messages
      const username = data.username || data.from
      addMessage(`${username}: ${data.text}`, 'received')
    })

    // Receive welcome message
    client.on('welcome', data => {
      addMessage(data.message, 'system')
    })

    // Receive sync message (after reconnection)
    client.on('sync', data => {
      addMessage(data.message, 'system')
    })

    let roomClosed = false

    client.onClose(reason => {
      console.log('Connection closed:', reason)

      if (reason === 'room closed') {
        roomClosed = true
        updateStatus('disconnected', 'Room Closed by Host')
        addMessage('The host has closed the room.', 'system')
        sendBtn.disabled = true
        leaveBtn.disabled = true
      } else if (!roomClosed) {
        // Only show disconnection message if room wasn't already closed
        updateStatus('disconnected', 'Disconnected')
        addMessage(`Connection closed: ${reason}`, 'system')
        sendBtn.disabled = true
        leaveBtn.disabled = true
      }
    })

    client.onError(error => {
      // Suppress data channel errors when room is closing (expected during teardown)
      if (roomClosed && error.message.includes('Data channel error')) {
        return
      }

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

    messageInput.addEventListener('keypress', e => {
      if (e.key === 'Enter') {
        sendBtn.click()
      }
    })

    // Leave room handler
    leaveBtn.addEventListener('click', async () => {
      if (confirm('Are you sure you want to leave the room?')) {
        addMessage('Leaving room...', 'system')
        await client.leave()
        addMessage('Left room', 'system')
        leaveBtn.disabled = true
        sendBtn.disabled = true
        updateStatus('disconnected', 'Disconnected')
      }
    })
  } catch (error) {
    console.error('Failed to join room:', error)
    alert(`Failed to join room: ${error.message}`)
    joinBtn.disabled = false
    joinBtn.textContent = 'Join Room'
  }
})
