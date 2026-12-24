import type {Connection} from 'tinypeer'

/** The part of a TinyPeer connection that rooms use. */
export type Link = Pick<Connection, 'send' | 'onMessage' | 'onClose' | 'close'>

/** The first item of every message, except for binary ones. */
export const kinds = {
  /** Client: token, join data, player ID if reconnecting. Host: player ID, state. */
  hello: 0,
  /** Type, data. Binary messages have their type as metadata instead. */
  message: 1,
  /** Client: nothing. Host: error code, reason. */
  bye: 2,
  /** Host: the player's ping. The client answers with an empty one. */
  ping: 3,
  /** Host: patch. */
  patch: 4,
  /** Client: nothing. Confirms a patch. */
  ack: 5
} as const

export const pingIntervalMs = 2000
/** After this many intervals without a message, a link counts as lost. */
export const maxMissedPings = 5

export const isBinary = (
  value: unknown
): value is ArrayBuffer | ArrayBufferView =>
  value instanceof ArrayBuffer || ArrayBuffer.isView(value)

const maxMessageBytes = 1024 * 1024

/**
 * Throws a TypeError if this is too much to send at once. Nothing else gets
 * through in the meantime, so on a slow connection it would look like a loss.
 */
export const checkSize = (data: unknown): void => {
  const {byteLength} = isBinary(data)
    ? data
    : new TextEncoder().encode(JSON.stringify(data))

  if (byteLength > maxMessageBytes) {
    throw new TypeError('Cannot send more than 1 MiB at once')
  }
}

/** Sends without waiting. Failures only matter if the caller made a mistake. */
export const post = (link: Link, message: unknown, type?: string): void => {
  link.send(message as Parameters<Link['send']>[0], type).catch(error => {
    if (error instanceof TypeError) {
      console.error(error)
    }
  })
}

export const postMessage = (link: Link, type: string, data: unknown): void => {
  if (isBinary(data)) {
    post(link, data, type)
  } else {
    post(link, [kinds.message, type, ...(data === undefined ? [] : [data])])
  }
}

const toLink = (port: MessagePort): Link => {
  let onMessage: Parameters<Link['onMessage']>[0] | undefined
  let onClose: Parameters<Link['onClose']>[0] | undefined
  let isClosing = false

  // Both sides hear about it, whoever starts.
  const close = (): void => {
    if (!isClosing) {
      isClosing = true
      port.postMessage(null)
    }
  }

  port.onmessage = ({data}: MessageEvent<[unknown, string?] | null>) => {
    if (data) {
      const [message, type] = data
      void onMessage?.(
        typeof message === 'string'
          ? JSON.parse(message)
          : (message as Uint8Array<ArrayBuffer>),
        type
      )
    } else {
      close()
      port.close()
      void onClose?.()
    }
  }

  return {
    // Converted like TinyPeer does, so that hosts notice what won't work.
    send: async (message, type) => {
      port.postMessage([
        ArrayBuffer.isView(message)
          ? new Uint8Array(
              message.buffer,
              message.byteOffset,
              message.byteLength
            ).slice()
          : message instanceof ArrayBuffer
            ? new Uint8Array(message)
            : JSON.stringify(message),
        type
      ])
    },
    onMessage: handler => {
      onMessage = handler as typeof onMessage
      return () => {}
    },
    onClose: handler => {
      onClose = handler
      return () => {}
    },
    close
  }
}

/** Connects the host to its own room. */
export const createLocalLinks = (): [Link, Link] => {
  const {port1, port2} = new MessageChannel()
  return [toLink(port1), toLink(port2)]
}
