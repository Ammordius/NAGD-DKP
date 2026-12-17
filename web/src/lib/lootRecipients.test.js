import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLootRecipients,
  computeWindowCutoffIso,
  fetchAllCharacterDkpSpent,
  fetchAssignedLootForWindow,
} from './lootRecipients.js'

function createMockLootClient(allRows, { returnCount = true, errorOnRange = null } = {}) {
  const calls = []
  return {
    calls,
    from(table) {
      const state = {
        table,
        select: null,
        selectOpts: null,
        orFilter: null,
        gte: null,
        order: null,
      }
      const builder = {
        select(cols, opts) {
          state.select = cols
          state.selectOpts = opts || null
          return builder
        },
        or(expr) {
          state.orFilter = expr
          return builder
        },
        gte(col, val) {
          state.gte = { col, val }
          return builder
        },
        order(col, opts) {
          state.order = { col, ascending: opts?.ascending !== false }
          return builder
        },
        async range(from, to) {
          calls.push({ ...state, from, to })
          if (errorOnRange && from === errorOnRange) {
            return { data: null, error: new Error(`boom at ${from}`), count: null }
          }
          let filtered = allRows.slice()
          if (state.orFilter === 'assigned_char_id.not.is.null,assigned_character_name.not.is.null') {
            filtered = filtered.filter((r) => r.assigned_char_id != null || r.assigned_character_name != null)
          }
          if (state.gte) {
            filtered = filtered.filter((r) => (r[state.gte.col] || '') >= state.gte.val)
          }
          if (state.order) {
            const { col, ascending } = state.order
            filtered.sort((a, b) => {
              const av = a[col]
              const bv = b[col]
              if (av === bv) return 0
              if (typeof av === 'number' && typeof bv === 'number') {
                return ascending ? av - bv : bv - av
              }
              return ascending
                ? String(av ?? '').localeCompare(String(bv ?? ''))
                : String(bv ?? '').localeCompare(String(av ?? ''))
            })
          }
          const slice = filtered.slice(from, to + 1)
          const count = returnCount && state.selectOpts?.count === 'exact' ? filtered.length : null
          return { data: slice, error: null, count }
        },
      }
      return builder
    },
  }
}

describe('computeWindowCutoffIso', () => {
  it('returns null for all time (months <= 0)', () => {
    assert.equal(computeWindowCutoffIso(0, new Date('2026-10-30T12:00:00Z')), null)
    assert.equal(computeWindowCutoffIso(-3, new Date('2026-10-30T12:00:00Z')), null)
  })

  it('subtracts months cleanly for windowed views', () => {
    assert.equal(computeWindowCutoffIso(6, new Date('2026-10-30T12:00:00Z')), '2026-04-30')
    assert.equal(computeWindowCutoffIso(12, new Date('2026-10-30T12:00:00Z')), '2025-10-30')
  })
})

describe('fetchAssignedLootForWindow', () => {
  it('paginates every assigned row across multiple pages without truncation on all time', async () => {
    const rows = []
    for (let i = 1; i <= 25; i += 1) {
      rows.push({
        id: i,
        raid_id: `r-${i}`,
        item_name: `Item ${i}`,
        cost: String(i),
        assigned_char_id: i % 5 === 0 ? null : `c-${i % 3}`,
        assigned_character_name: i % 5 === 0 ? null : `Toon${i % 3}`,
        date_iso: i <= 10 ? '2024-01-15' : '2026-10-01',
      })
    }
    // 20 assigned rows across 4 pages of size 6 (pages 0, 1, 2, 3).
    const client = createMockLootClient(rows, { returnCount: true })
    const result = await fetchAssignedLootForWindow(client, 0, { pageSize: 6, concurrency: 3 })

    assert.equal(result.length, 20)
    assert.equal(result[0].id, 1)
    assert.equal(result[result.length - 1].id, 24)
    assert.equal(client.calls[0].table, 'raid_loot_history')
    assert.equal(client.calls[0].gte, null)
    assert.deepEqual(client.calls[0].order, { col: 'id', ascending: true })
    assert.equal(client.calls.length, 4)
  })

  it('applies date_iso filter for windowed queries and skips extra requests when one page suffices', async () => {
    const rows = [
      { id: 1, raid_id: 'old', item_name: 'Old Blade', cost: '10', assigned_char_id: '1', assigned_character_name: 'Badammo', date_iso: '2025-01-01' },
      { id: 2, raid_id: 'new', item_name: 'New Blade', cost: '25', assigned_char_id: '1', assigned_character_name: 'Badammo', date_iso: '2026-09-15' },
    ]
    const client = createMockLootClient(rows, { returnCount: true })
    const result = await fetchAssignedLootForWindow(client, 6, {
      now: new Date('2026-10-30T12:00:00Z'),
      pageSize: 10,
    })

    assert.equal(result.length, 1)
    assert.equal(result[0].item_name, 'New Blade')
    assert.deepEqual(client.calls[0].gte, { col: 'date_iso', val: '2026-04-30' })
    assert.equal(client.calls.length, 1)
  })

  it('falls back to sequential range pagination when exact count is unavailable', async () => {
    const rows = Array.from({ length: 13 }, (_, idx) => ({
      id: idx + 1,
      raid_id: 'r1',
      item_name: `Item ${idx + 1}`,
      cost: '5',
      assigned_char_id: '10',
      assigned_character_name: 'Oopp',
      date_iso: '2026-08-01',
    }))
    const client = createMockLootClient(rows, { returnCount: false })
    const result = await fetchAssignedLootForWindow(client, 0, { pageSize: 5 })

    assert.equal(result.length, 13)
    assert.equal(client.calls.length, 3)
  })

  it('propagates query errors instead of silently returning partial loot', async () => {
    const rows = Array.from({ length: 12 }, (_, idx) => ({
      id: idx + 1,
      raid_id: 'r1',
      item_name: `Item ${idx + 1}`,
      cost: '5',
      assigned_char_id: '10',
      assigned_character_name: 'Oopp',
      date_iso: '2026-08-01',
    }))
    const client = createMockLootClient(rows, { returnCount: true, errorOnRange: 5 })
    await assert.rejects(
      () => fetchAssignedLootForWindow(client, 0, { pageSize: 5, concurrency: 2 }),
      /boom at 5/,
    )
  })
})

describe('fetchAllCharacterDkpSpent', () => {
  it('paginates character_dkp_spent ordered by character_key past one page', async () => {
    const rows = [
      { character_key: '100', char_id: '100', character_name: 'Badammo', total_spent: 200 },
      { character_key: '200', char_id: '200', character_name: 'Oopp', total_spent: 274 },
      { character_key: 'Badammo', char_id: null, character_name: 'Badammo', total_spent: 37 },
    ]
    const client = createMockLootClient(rows)
    const { spentByKey } = await fetchAllCharacterDkpSpent(client, { pageSize: 2 })

    assert.equal(client.calls.length, 2)
    assert.deepEqual(client.calls[0].order, { col: 'character_key', ascending: true })
    assert.equal(spentByKey['100'], 200)
    assert.equal(spentByKey['200'], 274)
    assert.equal(spentByKey.Badammo, 37)
  })
})

describe('buildLootRecipients', () => {
  const characters = [
    { char_id: '100', name: 'Badammo', class_name: 'Warrior' },
    { char_id: '200', name: 'Oopp', class_name: 'Warrior' },
    { char_id: '300', name: 'Merlin', class_name: 'Necromancer' },
  ]
  const accounts = [
    { account_id: 'acc-1', display_name: 'Ammordius', toon_names: 'Badammo' },
    { account_id: 'acc-2', display_name: 'Dopp', toon_names: 'Oopp' },
    { account_id: 'acc-3', display_name: 'Merlin', toon_names: 'Merlin' },
  ]
  const getAccountId = (key) => {
    if (key === '100' || key === 'Badammo') return 'acc-1'
    if (key === '200' || key === 'Oopp') return 'acc-2'
    if (key === '300' || key === 'Merlin') return 'acc-3'
    return null
  }
  const loot = [
    { id: 1, raid_id: 'r1', item_name: 'Old Helm', cost: '10', assigned_char_id: '100', assigned_character_name: 'Badammo', date_iso: '2025-02-01' },
    { id: 2, raid_id: 'r2', item_name: 'New Sword', cost: '40', assigned_char_id: '100', assigned_character_name: '', date_iso: '2026-10-10' },
    { id: 3, raid_id: 'r2', item_name: 'Bracer', cost: '8', assigned_char_id: '200', assigned_character_name: 'Oopp', date_iso: '2026-10-12' },
    { id: 4, raid_id: 'r2', item_name: 'Unassigned', cost: '99', assigned_char_id: '  ', assigned_character_name: '', date_iso: '2026-10-12' },
    { id: 5, raid_id: 'r3', item_name: 'Robe', cost: '30', assigned_char_id: '300', assigned_character_name: 'Merlin', date_iso: '2026-10-05' },
  ]

  it('skips blank assignments, merges char_id-only rows onto resolved character name, sums id+name spent, and sorts items newest-first', () => {
    const { recipients, classList } = buildLootRecipients({
      loot,
      characters,
      accounts,
      getAccountId,
      accountBalanceByAccountId: { 'acc-1': 67, 'acc-2': 53, 'acc-3': 120 },
      accountTotalsByAccountId: {
        'acc-1': { earned: 304, spent: 237, balance: 67 },
      },
      characterDkpSpent: {
        spentByKey: { '100': 200, Badammo: 37, '200': 274, '300': 30 },
        fallbackByMeta: {},
      },
      classFilter: 'Warrior',
      sortBy: 'accountDkpTotal',
      months: 0,
    })

    assert.deepEqual(classList, ['Necromancer', 'Warrior'])
    assert.equal(recipients.length, 2)
    assert.equal(recipients[0].character_name, 'Badammo')
    assert.equal(recipients[0].account_display_name, 'Ammordius')
    assert.equal(recipients[0].dkpSpentOnToon, 50)
    assert.equal(recipients[0].characterDkpSpentTotal, 237)
    assert.equal(recipients[0].accountDkpTotal, 67)
    assert.deepEqual(
      recipients[0].lootItems.map((it) => it.item_name),
      ['New Sword', 'Old Helm'],
    )
    assert.equal(recipients[1].character_name, 'Oopp')
  })

  it('supports dkpSpentToon (all-time vs window) and lastLootFirst sort modes', () => {
    const base = {
      loot,
      characters,
      accounts,
      getAccountId,
      accountBalanceByAccountId: { 'acc-1': 67, 'acc-2': 53, 'acc-3': 120 },
      characterDkpSpent: { spentByKey: { '100': 237, '200': 274, '300': 30 } },
    }

    const byAllTime = buildLootRecipients({ ...base, sortBy: 'dkpSpentToon', months: 0 })
    assert.deepEqual(byAllTime.recipients.map((r) => r.character_name), ['Oopp', 'Badammo', 'Merlin'])

    const byWindow = buildLootRecipients({ ...base, sortBy: 'dkpSpentToon', months: 6 })
    assert.deepEqual(byWindow.recipients.map((r) => r.character_name), ['Badammo', 'Merlin', 'Oopp'])

    const byRecent = buildLootRecipients({ ...base, sortBy: 'lastLootFirst', months: 0 })
    assert.deepEqual(byRecent.recipients.map((r) => r.character_name), ['Oopp', 'Badammo', 'Merlin'])
  })
})
