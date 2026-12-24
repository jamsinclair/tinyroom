import assert from 'node:assert/strict'
import {test} from 'node:test'
import type {JsonValue} from 'tinypeer'
import {applyPatch, createTracker, diff} from '../../src/patch.ts'

const cases: [name: string, from: JsonValue, to: JsonValue, patch: unknown][] =
  [
    ['no change', {a: [1, {b: 2}]}, {a: [1, {b: 2}]}, undefined],
    ['a nested value', {a: {b: 1, c: 1}}, {a: {b: 2, c: 1}}, {a: {b: [2]}}],
    ['a new key', {}, {a: {b: 1}}, {a: [{b: 1}]}],
    ['a removed key', {a: 1, b: 1}, {b: 1}, {a: 0}],
    ['a key set to 0', {a: 1}, {a: 0}, {a: [0]}],
    ['an item', [1, 2, 3], [1, 5, 3], {1: [5]}],
    ['a longer array', [1], [1, [2]], {1: [[2]], length: [2]}],
    ['a shorter array', [1, 2], [1], {length: [1]}],
    ['an array to an object', {a: []}, {a: {}}, {a: [{}]}],
    ['an object to null', {a: {}}, {a: null}, {a: [null]}],
    ['a key called length', {length: 1}, {length: 2}, {length: [2]}],
    ['the root', null, {a: 1}, [{a: 1}]],
    [
      'keys that objects inherit',
      {},
      JSON.parse('{"__proto__": {"a": 1}, "constructor": 1}') as JsonValue,
      JSON.parse('{"__proto__": [{"a": 1}], "constructor": [1]}')
    ]
  ]

for (const [name, from, to, patch] of cases) {
  test(`patches ${name}`, () => {
    const before = structuredClone(from)
    const actual = diff(from, to)
    assert.deepEqual(actual, patch)

    if (actual !== undefined) {
      const sent = JSON.parse(JSON.stringify(actual)) as typeof actual
      assert.equal(JSON.stringify(applyPatch(from, sent)), JSON.stringify(to))
    }

    assert.deepEqual(from, before)
  })
}

test('patches random changes', () => {
  const random = (max: number): number => Math.floor(Math.random() * max)
  const create = (depth: number): JsonValue => {
    const kind = random(depth ? 5 : 3)

    if (kind === 3) {
      return Array.from({length: random(4)}, () => create(depth - 1))
    }

    if (kind === 4) {
      return Object.fromEntries(
        Array.from({length: random(4)}, () => [
          'abcd'[random(4)],
          create(depth - 1)
        ])
      ) as JsonValue
    }

    return [null, random(3), 'text'][kind]!
  }

  for (let index = 0; index < 5000; index++) {
    const from = create(4)
    const to = create(4)
    const patch = diff(from, to)
    assert.deepEqual(patch === undefined ? from : applyPatch(from, patch), to)
  }
})

test('keeps what did not change', () => {
  const from = {a: {x: 1}, b: {x: 1}}
  const to = applyPatch(from, {a: {x: [2]}}) as typeof from
  assert.notEqual(to, from)
  assert.notEqual(to.a, from.a)
  assert.equal(to.b, from.b)
})

test('tracks changes to the same object', () => {
  const tracker = createTracker()
  const state: Record<string, unknown> = {a: 1}
  tracker.update(state)
  const first = tracker.value!
  assert.deepEqual(first, {a: 1})
  assert.deepEqual(tracker.getPatch(null), [{a: 1}])
  assert.equal(tracker.getPatch(first), undefined)
  tracker.update(state)
  assert.equal(tracker.value, first)
  state['a'] = 2
  state['b'] = undefined
  tracker.update(state)
  const second = tracker.value!
  assert.deepEqual(tracker.getPatch(first), {a: [2]})
  state['c'] = 3
  tracker.update(state)
  assert.deepEqual(tracker.getPatch(first), {a: [2], c: [3]})
  assert.deepEqual(tracker.getPatch(second), {c: [3]})
  assert.deepEqual(first, {a: 1})
})
