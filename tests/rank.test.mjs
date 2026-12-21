import test from 'node:test'
import assert from 'node:assert/strict'
import { rankBetween } from '../src/rank.ts'

const ascii = /^[0-9A-Za-z]+$/

function assertValid(ranks) {
  for (const rank of ranks) {
    assert.match(rank, ascii)
    assert.ok(rank.length > 0)
  }
  for (let index = 1; index < ranks.length; index += 1) {
    assert.ok(ranks[index - 1] < ranks[index], `${ranks[index - 1]} should sort before ${ranks[index]}`)
  }
  assert.equal(new Set(ranks).size, ranks.length)
}

function insertAt(ranks, index) {
  const rank = rankBetween(ranks[index - 1], ranks[index])
  ranks.splice(index, 0, rank)
}

test('rankBetween returns ASCII variable-length ranks between neighbours', () => {
  const first = rankBetween(undefined, undefined)
  const after = rankBetween(first, undefined)
  const before = rankBetween(undefined, first)
  const middle = rankBetween(first, after)
  assertValid([before, first, middle, after])
  assert.notEqual(first, '')
  assert.ok(middle.length >= first.length)
})

test('repeated inserts before the first sibling preserve strict order', () => {
  const ranks = [rankBetween(undefined, undefined)]
  for (let index = 0; index < 200; index += 1) insertAt(ranks, 0)
  assertValid(ranks)
})

test('repeated inserts between the same neighbours preserve strict order in both directions', () => {
  const ranks = ['a', 'z']
  for (let index = 0; index < 150; index += 1) {
    const rank = rankBetween(ranks[0], ranks[1])
    assert.ok(ranks[0] < rank && rank < ranks[1])
    ranks.splice(1, 0, rank)
  }
  assertValid(ranks)

  const descending = ['a', 'b']
  for (let index = 0; index < 150; index += 1) {
    const rank = rankBetween(descending[0], descending[1])
    assert.ok(descending[0] < rank && rank < descending[1])
    descending.splice(1, 0, rank)
  }
  assertValid(descending)
})

test('repeated inserts at the end preserve order and leave unrelated ranks untouched', () => {
  const ranks = ['a0', 'a1', 'a2']
  const original = [...ranks]
  for (let index = 0; index < 150; index += 1) insertAt(ranks, ranks.length)
  for (let index = 0; index < 100; index += 1) insertAt(ranks, 2)
  for (let index = 0; index < 100; index += 1) insertAt(ranks, 0)
  assertValid(ranks)
  const untouched = ranks.filter(rank => original.includes(rank))
  assert.deepEqual(untouched, original)
})

test('rankBetween accepts uppercase backend ranks in ASCII binary order', () => {
  const ranks = ['0', '9', 'A', 'B', 'Z', 'a', 'aB', 'b']
  assertValid(ranks)
  for (let index = 1; index < ranks.length; index += 1) {
    const rank = rankBetween(ranks[index - 1], ranks[index])
    assert.match(rank, ascii)
    assert.ok(ranks[index - 1] < rank && rank < ranks[index])
  }
  const after = rankBetween('a', undefined)
  assert.equal(after, 'aa')
  assert.equal(rankBetween('A', 'B'), 'Aa')
})

test('rankBetween rejects reversed or invalid bounds', () => {
  assert.throws(() => rankBetween('b', 'a'))
  assert.throws(() => rankBetween('a', 'a'))
  assert.throws(() => rankBetween('not-valid!', undefined))
})
