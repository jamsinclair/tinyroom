/** Data is optional in the arguments if its type is not known. */
export type MessageArgs<
  Messages,
  Type extends keyof Messages
> = unknown extends Messages[Type]
  ? [type: Type, data?: unknown]
  : [type: Type, data: Messages[Type]]

export type Player<Events = Record<string, unknown>> = {
  /** Stays the same when the player reconnects. Safe to share. */
  readonly id: string
  readonly isHost: boolean
  readonly isConnected: boolean
  /** Round trip in milliseconds, or 0 if not measured yet. */
  readonly ping: number
  send: <Type extends keyof Events & string>(
    ...args: MessageArgs<Events, Type>
  ) => void
  /** Removes the player. In onJoin, this refuses them instead. */
  kick: (reason?: string) => void
}

/** The room as the host's hooks see it. */
export type HostRoom<State, Events = Record<string, unknown>> = {
  readonly id: string
  /** Change this however you like, or replace it. */
  state: State
  /** By ID. Includes players who may still reconnect. */
  readonly players: ReadonlyMap<string, Player<Events>>
  broadcast: <Type extends keyof Events & string>(
    ...args: [
      ...MessageArgs<Events, Type>,
      options?: {except?: Player<Events> | undefined}
    ]
  ) => void
}

export type RoomDefinition<State, View, Messages, Events, JoinData> = {
  /** Keeps your room IDs apart from those of other apps on the same server. */
  name: string
  /** Including the host. Default: no limit. */
  maxPlayers?: number
  /** How often to run onTick, per second. Default: 20. */
  tickRate?: number
  /** How often to send changes to the state, per second. Default: 20. */
  sendRate?: number
  /**
   * How long to keep a place for players who lose connection. Default: 30s. Use
   * Infinity for no limit.
   */
  reconnectMs?: number
  /** Creates the initial state. Only JSON values. */
  state: () => State
  /** Picks what a player gets to see. Default: everything. */
  view?: (state: State, player: Player<Events>) => View
  /** Only for its type: what the host can send, as `{} as {type: data}`. */
  events?: Events
  onJoin?: (
    room: HostRoom<State, Events>,
    player: Player<Events>,
    data: JoinData
  ) => void
  /** They lost connection or came back: see `player.isConnected`. */
  onConnectionChange?: (
    room: HostRoom<State, Events>,
    player: Player<Events>
  ) => void
  /** Gone for good. */
  onLeave?: (room: HostRoom<State, Events>, player: Player<Events>) => void
  /** Gets the length of a tick in seconds, which is always 1 / tickRate. */
  onTick?: (room: HostRoom<State, Events>, seconds: number) => void
  /** Handlers for what players send. Types are not checked at runtime. */
  messages?: {
    [Type in keyof Messages]: (
      room: HostRoom<State, Events>,
      player: Player<Events>,
      data: Messages[Type]
    ) => void
  }
}

/** Returns the definition as is. It only helps TypeScript to work out types. */
export const defineRoom = <
  State,
  View = State,
  Messages = Record<never, never>,
  Events = Record<string, unknown>,
  JoinData = unknown
>(
  definition: RoomDefinition<State, View, Messages, Events, JoinData>
): RoomDefinition<State, View, Messages, Events, JoinData> => definition
