import type {JsonValue} from 'tinypeer'

type JsonObject = {[key: string]: JsonValue}

/**
 * How to get from one JSON value to another: `[value]` replaces it, `0` removes
 * it, and an object holds the patches of its children. Arrays work like objects,
 * with an extra `length` if that changed.
 */
export type Patch = [JsonValue] | 0 | {[key: string]: Patch}

const isContainer = (value: JsonValue): value is JsonObject | JsonValue[] =>
  typeof value === 'object' && value !== null

/** Returns undefined if there is no difference. */
export const diff = (from: JsonValue, to: JsonValue): Patch | undefined => {
  if (from === to) {
    return undefined
  }

  if (
    !isContainer(from) ||
    !isContainer(to) ||
    Array.isArray(from) !== Array.isArray(to)
  ) {
    return [to]
  }

  const before = from as JsonObject
  const after = to as JsonObject
  const changes: [string, Patch][] = []

  for (const key of Object.keys(after)) {
    const change = Object.hasOwn(before, key)
      ? diff(before[key]!, after[key]!)
      : ([after[key]!] satisfies Patch)

    if (change !== undefined) {
      changes.push([key, change])
    }
  }

  if (Array.isArray(to)) {
    if (to.length !== from['length']) {
      changes.push(['length', [to.length]])
    }
  } else {
    for (const key of Object.keys(before)) {
      if (!Object.hasOwn(after, key)) {
        changes.push([key, 0])
      }
    }
  }

  // Not assigned one by one, as that would go wrong for `__proto__`.
  return changes.length ? Object.fromEntries(changes) : undefined
}

/** Leaves the original alone, and reuses every part that did not change. */
export const applyPatch = (value: JsonValue, patch: Patch): JsonValue => {
  if (Array.isArray(patch)) {
    return patch[0]
  }

  if (Array.isArray(value)) {
    const copy = [...value]

    for (const [key, change] of Object.entries(patch)) {
      if (key === 'length') {
        copy.length = (change as [number])[0]
      } else {
        copy[Number(key)] = applyPatch(copy[Number(key)]!, change)
      }
    }

    return copy
  }

  const entries = new Map(Object.entries(value as JsonObject))

  for (const [key, change] of Object.entries(patch)) {
    if (change === 0) {
      entries.delete(key)
    } else {
      entries.set(key, applyPatch(entries.get(key)!, change))
    }
  }

  return Object.fromEntries(entries)
}

export type Tracker = {
  /** The last tracked value, as JSON. Undefined before the first update. */
  readonly value: JsonValue | undefined
  /** Returns what changed since the last time, if anything did. */
  update: (value: unknown) => Patch | undefined
}

export const createTracker = (): Tracker => {
  let json: string | undefined
  let value: JsonValue | undefined

  return {
    get value() {
      return value
    },

    update: current => {
      const newJson = JSON.stringify(current) ?? 'null'

      if (newJson === json) {
        return undefined
      }

      const previous = value ?? null
      json = newJson
      value = JSON.parse(json) as JsonValue
      return diff(previous, value)
    }
  }
}
