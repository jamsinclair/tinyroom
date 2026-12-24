import {PeerError} from 'tinypeer'

export type RoomErrorCode =
  | 'not-found'
  | 'taken'
  | 'full'
  | 'kicked'
  | 'closed'
  | 'expired'
  | 'unreachable'

export class RoomError extends Error {
  override name = 'RoomError'
  readonly code: RoomErrorCode

  constructor(code: RoomErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

export const hasCode = (error: unknown, ...codes: RoomErrorCode[]): boolean =>
  error instanceof RoomError && codes.includes(error.code)

/** Wraps connection problems. Mistakes in the arguments are passed through. */
export const toRoomError = (error: unknown): unknown => {
  if (error instanceof RoomError || error instanceof TypeError) {
    return error
  }

  const code = error instanceof PeerError ? error.code : undefined

  if (code === 'peer-unavailable') {
    return new RoomError('not-found', 'There is no such room', {cause: error})
  }

  if (code === 'unavailable-id') {
    return new RoomError('taken', 'This room already exists', {cause: error})
  }

  return new RoomError(
    'unreachable',
    error instanceof Error ? error.message : String(error),
    {cause: error}
  )
}
