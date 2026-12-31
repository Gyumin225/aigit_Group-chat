import test from 'node:test'
import assert from 'node:assert/strict'
import { coordinatorOf, memberControl } from '../room.mjs'

test('Changing the room leader replaces the previous selection', () => {
  const people = ['a', 'b', 'c'].map(id => ({ id, name: id, state: 'joined' }))
  const room = { kind: 'chat', people }
  people[2].paused = true
  for (const member of people.slice(0, 2)) {
    memberControl(room, member, 'leader')
    assert.equal(coordinatorOf(room), member)
    assert.equal(room.leaderId, member.id)
  }
  assert.throws(() => memberControl(room, people[2], 'leader'))
  assert.equal(coordinatorOf(room), people[1])
})
