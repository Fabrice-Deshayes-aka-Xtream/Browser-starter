import {describe, expect, it} from 'vitest'
import {
  guardDeletions,
  hashString,
  type LocalEntry,
  planSync,
  type RemoteEntry,
  resolveOrder,
  stableStringify,
  type SyncRecord,
} from './syncMerge'

const local = (id: string, hash: string, updatedAt = 1): LocalEntry => ({id, hash, updatedAt})
const remote = (id: string, hash: string, updatedAt = 1): RemoteEntry => ({
  id,
  fileId: `f-${id}`,
  hash,
  updatedAt,
})
const record = (id: string, hash: string): SyncRecord => ({fileId: `f-${id}`, hash, updatedAt: 1})

describe('planSync', () => {
  it('uploads a new local workspace and downloads a new remote one', () => {
    expect(planSync([local('a', 'h')], [remote('b', 'h')], {})).toEqual([
      {type: 'upload', id: 'a'},
      {type: 'download', id: 'b'},
    ])
  })

  it('propagates a remote deletion of an unchanged workspace', () => {
    expect(planSync([local('a', 'h')], [], {a: record('a', 'h')})).toEqual([
      {type: 'deleteLocal', id: 'a'},
    ])
  })

  it('propagates a local deletion of an unchanged workspace', () => {
    expect(planSync([], [remote('a', 'h')], {a: record('a', 'h')})).toEqual([
      {type: 'deleteRemote', id: 'a'},
    ])
  })

  it('keeps an edited workspace deleted on the other side', () => {
    expect(planSync([local('a', 'new')], [], {a: record('a', 'old')})).toEqual([
      {type: 'upload', id: 'a'},
    ])
    expect(planSync([], [remote('a', 'new')], {a: record('a', 'old')})).toEqual([
      {type: 'download', id: 'a'},
    ])
  })

  it('propagates a single-sided edit', () => {
    const records = {a: record('a', 'old')}
    expect(planSync([local('a', 'new')], [remote('a', 'old')], records)).toEqual([
      {type: 'upload', id: 'a'},
    ])
    expect(planSync([local('a', 'old')], [remote('a', 'new')], records)).toEqual([
      {type: 'download', id: 'a'},
    ])
  })

  it('does nothing when both sides are identical and recorded', () => {
    expect(planSync([local('a', 'h')], [remote('a', 'h')], {a: record('a', 'h')})).toEqual([])
  })

  it('only links identical workspaces that are not recorded yet', () => {
    expect(planSync([local('a', 'h')], [remote('a', 'h')], {})).toEqual([{type: 'link', id: 'a'}])
  })

  it('lets the most recent edit win and breaks ties deterministically', () => {
    const records = {a: record('a', 'old')}
    expect(planSync([local('a', 'l', 5)], [remote('a', 'r', 3)], records)).toEqual([
      {type: 'upload', id: 'a'},
    ])
    expect(planSync([local('a', 'l', 3)], [remote('a', 'r', 5)], records)).toEqual([
      {type: 'download', id: 'a'},
    ])
    const a = planSync([local('a', 'x', 4)], [remote('a', 'y', 4)], records)
    const b = planSync([local('a', 'y', 4)], [remote('a', 'x', 4)], records)
    expect(a[0]!.type).not.toBe(b[0]!.type)
  })

  it('replaces local content with the remote one', () => {
    expect(
      planSync([local('a', 'l'), local('c', 'h')], [remote('b', 'r'), remote('c', 'h')], {}, 'replace'),
    ).toEqual([
      {type: 'deleteLocal', id: 'a'},
      {type: 'link', id: 'c'},
      {type: 'download', id: 'b'},
    ])
  })
})

describe('guardDeletions', () => {
  it('never deletes the last local workspace', () => {
    const plan = guardDeletions([{type: 'deleteLocal', id: 'a'}], ['a'])
    expect(plan.actions).toEqual([{type: 'upload', id: 'a'}])
    expect(plan.needsConfirmation).toBe(false)
  })

  it('allows deleting when a downloaded workspace remains', () => {
    const plan = guardDeletions(
      [
        {type: 'deleteLocal', id: 'a'},
        {type: 'download', id: 'b'},
      ],
      ['a'],
    )
    expect(plan.localDeletions).toBe(1)
  })

  it('asks for confirmation when half or more of the workspaces would go', () => {
    const actions = [
      {type: 'deleteLocal', id: 'a'},
      {type: 'deleteLocal', id: 'b'},
    ] as const
    expect(guardDeletions([...actions], ['a', 'b', 'c']).needsConfirmation).toBe(true)
    expect(guardDeletions([...actions], ['a', 'b', 'c', 'd', 'e']).needsConfirmation).toBe(false)
    expect(guardDeletions([...actions], ['a', 'b', 'c'], 'replace').needsConfirmation).toBe(false)
  })
})

describe('resolveOrder', () => {
  it('follows the remote order when nothing was reordered locally', () => {
    const result = resolveOrder({
      localIds: ['a', 'b', 'c'],
      remote: {order: ['c', 'a', 'b'], updatedAt: 2},
      synced: {order: ['a', 'b', 'c'], updatedAt: 1},
    })
    expect(result).toEqual({order: ['c', 'a', 'b'], pushIndex: false})
  })

  it('keeps and pushes a local reorder', () => {
    const result = resolveOrder({
      localIds: ['b', 'a'],
      remote: {order: ['a', 'b'], updatedAt: 1},
      synced: {order: ['a', 'b'], updatedAt: 1},
    })
    expect(result).toEqual({order: ['b', 'a'], pushIndex: true})
  })

  it('appends new local workspaces and pushes the index', () => {
    const result = resolveOrder({
      localIds: ['a', 'b', 'n'],
      remote: {order: ['a', 'b'], updatedAt: 1},
      synced: {order: ['a', 'b'], updatedAt: 1},
    })
    expect(result).toEqual({order: ['a', 'b', 'n'], pushIndex: true})
  })

  it('creates the index when it does not exist', () => {
    expect(resolveOrder({localIds: ['a'], remote: null, synced: null}).pushIndex).toBe(true)
  })
})

describe('hashing', () => {
  it('is independent from the key order', () => {
    expect(stableStringify({a: 1, b: [{d: 1, c: 2}]})).toBe(
      stableStringify({b: [{c: 2, d: 1}], a: 1}),
    )
    expect(hashString('x')).not.toBe(hashString('y'))
  })
})
