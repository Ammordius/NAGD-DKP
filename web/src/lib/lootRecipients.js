import { sumCharacterSpent } from './characterSpent.js'

export const LOOT_HISTORY_PAGE_SIZE = 1000
export const LOOT_HISTORY_CONCURRENCY = 4
export const LOOT_HISTORY_SELECT =
  'id, raid_id, item_name, cost, assigned_char_id, assigned_character_name, date_iso'
export const CHARACTER_DKP_SPENT_SELECT =
  'character_key, char_id, character_name, total_spent'

export const MONTHS_OPTIONS = [
  { value: 1, label: 'Last 1 month' },
  { value: 3, label: 'Last 3 months' },
  { value: 6, label: 'Last 6 months' },
  { value: 12, label: 'Last 1 year' },
  { value: 0, label: 'All time' },
]

function toTrimmed(v) {
  return v != null && v !== '' ? String(v).trim() : ''
}

/**
 * Compute inclusive YYYY-MM-DD cutoff date for the given window in months.
 * Returns null for All time (months <= 0).
 */
export function computeWindowCutoffIso(months, now = new Date()) {
  const m = Number(months)
  if (!Number.isFinite(m) || m <= 0) return null
  const cutoff = new Date(now.getTime())
  cutoff.setMonth(cutoff.getMonth() - m)
  return cutoff.toISOString().slice(0, 10)
}

function dedupeByLootId(rows) {
  const seen = new Set()
  const out = []
  for (const row of rows) {
    if (row && row.id != null) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
    }
    out.push(row)
  }
  return out
}

/**
 * Fetch every assigned loot row for the selected time window from raid_loot_history.
 * Filters out unassigned rows and applies date_iso in Postgres, orders by primary key id
 * for stable pagination, and parallelizes remaining range pages once exact count is known.
 */
export async function fetchAssignedLootForWindow(
  client,
  months,
  {
    now = new Date(),
    pageSize = LOOT_HISTORY_PAGE_SIZE,
    concurrency = LOOT_HISTORY_CONCURRENCY,
  } = {},
) {
  const safePageSize = Math.min(Math.max(1, Number(pageSize) || LOOT_HISTORY_PAGE_SIZE), LOOT_HISTORY_PAGE_SIZE)
  const safeConcurrency = Math.max(1, Number(concurrency) || LOOT_HISTORY_CONCURRENCY)
  const cutoffIso = computeWindowCutoffIso(months, now)

  const buildQuery = (withCount) => {
    let q = client.from('raid_loot_history')
    q = withCount
      ? q.select(LOOT_HISTORY_SELECT, { count: 'exact' })
      : q.select(LOOT_HISTORY_SELECT)
    q = q.or('assigned_char_id.not.is.null,assigned_character_name.not.is.null')
    if (cutoffIso) {
      q = q.gte('date_iso', cutoffIso)
    }
    return q.order('id', { ascending: true })
  }

  const firstRes = await buildQuery(true).range(0, safePageSize - 1)
  if (firstRes.error) throw firstRes.error
  const firstRows = firstRes.data || []
  if (firstRows.length < safePageSize) return dedupeByLootId(firstRows)

  const totalCount =
    typeof firstRes.count === 'number' && Number.isFinite(firstRes.count)
      ? firstRes.count
      : null

  const allRows = [...firstRows]

  if (totalCount != null) {
    const totalPages = Math.ceil(totalCount / safePageSize)
    if (totalPages > 1) {
      const pageIndices = []
      for (let p = 1; p < totalPages; p += 1) pageIndices.push(p)
      const pageResults = new Array(pageIndices.length)
      let cursor = 0
      const workerCount = Math.min(safeConcurrency, pageIndices.length)
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < pageIndices.length) {
          const slot = cursor
          cursor += 1
          const pageIndex = pageIndices[slot]
          const from = pageIndex * safePageSize
          const res = await buildQuery(false).range(from, from + safePageSize - 1)
          if (res.error) throw res.error
          pageResults[slot] = res.data || []
        }
      })
      await Promise.all(workers)
      for (const rows of pageResults) {
        allRows.push(...rows)
      }
      // If rows were inserted concurrently after page 0's count, drain any trailing full page.
      const lastPage = pageResults[pageResults.length - 1] || []
      if (lastPage.length >= safePageSize) {
        let from = totalPages * safePageSize
        for (;;) {
          const res = await buildQuery(false).range(from, from + safePageSize - 1)
          if (res.error) throw res.error
          const rows = res.data || []
          allRows.push(...rows)
          if (rows.length < safePageSize) break
          from += safePageSize
        }
      }
    }
    return dedupeByLootId(allRows)
  }

  // Fallback when count is unavailable (e.g., simplified mocks or header stripped).
  let from = safePageSize
  for (;;) {
    const res = await buildQuery(false).range(from, from + safePageSize - 1)
    if (res.error) throw res.error
    const rows = res.data || []
    allRows.push(...rows)
    if (rows.length < safePageSize) break
    from += safePageSize
  }
  return dedupeByLootId(allRows)
}

/**
 * Fetch all rows from character_dkp_spent using deterministic range pagination
 * so totals are never silently truncated past 1,000 characters.
 */
export async function fetchAllCharacterDkpSpent(
  client,
  { pageSize = LOOT_HISTORY_PAGE_SIZE } = {},
) {
  const safePageSize = Math.min(Math.max(1, Number(pageSize) || LOOT_HISTORY_PAGE_SIZE), LOOT_HISTORY_PAGE_SIZE)
  const spentByKey = {}
  const fallbackByMeta = {}
  let from = 0
  for (;;) {
    const { data, error } = await client
      .from('character_dkp_spent')
      .select(CHARACTER_DKP_SPENT_SELECT)
      .order('character_key', { ascending: true })
      .range(from, from + safePageSize - 1)
    if (error) throw error
    const rows = data || []
    for (const row of rows) {
      const total = parseFloat(row?.total_spent || 0) || 0
      const key = toTrimmed(row?.character_key)
      if (key) spentByKey[key] = total
      const charId = toTrimmed(row?.char_id)
      const charName = toTrimmed(row?.character_name)
      if (charId) fallbackByMeta[charId] = (fallbackByMeta[charId] || 0) + total
      if (charName && charName !== charId) {
        fallbackByMeta[charName] = (fallbackByMeta[charName] || 0) + total
      }
    }
    if (rows.length < safePageSize) break
    from += safePageSize
  }
  return { spentByKey, fallbackByMeta }
}

/**
 * Aggregate assigned loot rows into Character History recipients, class filter options,
 * and sorted display rows.
 */
export function buildLootRecipients({
  loot = [],
  characters = [],
  accounts = [],
  getAccountId,
  accountBalanceByAccountId = {},
  accountTotalsByAccountId = {},
  characterDkpSpent = {},
  classFilter = '',
  sortBy = 'accountDkpTotal',
  months = 6,
}) {
  const charById = {}
  const charByName = {}
  const charByLowerName = {}
  for (const c of characters || []) {
    if (!c) continue
    const cid = toTrimmed(c.char_id)
    const name = toTrimmed(c.name)
    if (cid) charById[cid] = c
    if (name) {
      if (!charByName[name]) charByName[name] = c
      const lower = name.toLowerCase()
      if (!charByLowerName[lower]) charByLowerName[lower] = c
    }
  }

  const accountDisplayById = {}
  if (Array.isArray(accounts)) {
    for (const row of accounts) {
      const aid = toTrimmed(row?.account_id)
      if (!aid) continue
      const display = toTrimmed(row.display_name)
      const firstToon = toTrimmed((row.toon_names || '').split(',')[0])
      accountDisplayById[aid] = display || firstToon || aid
    }
  } else if (accounts && typeof accounts === 'object') {
    Object.assign(accountDisplayById, accounts)
  }

  const spentByKey =
    characterDkpSpent && typeof characterDkpSpent === 'object' && characterDkpSpent.spentByKey
      ? characterDkpSpent.spentByKey
      : (characterDkpSpent || {})
  const fallbackByMeta =
    characterDkpSpent && typeof characterDkpSpent === 'object' && characterDkpSpent.fallbackByMeta
      ? characterDkpSpent.fallbackByMeta
      : null

  const resolveCharacter = (charName, charId) =>
    (charId && charById[charId]) ||
    (charName && charByName[charName]) ||
    (charId && charByName[charId]) ||
    (charName && charById[charName]) ||
    (charName && charByLowerName[charName.toLowerCase()]) ||
    null

  const byKey = {}
  for (const row of loot || []) {
    const rawName = toTrimmed(row?.assigned_character_name)
    const rawId = toTrimmed(row?.assigned_char_id)
    if (!rawName && !rawId) continue

    const charRow = resolveCharacter(rawName, rawId)
    const resolvedName = rawName || toTrimmed(charRow?.name)
    const key = resolvedName || rawId
    if (!byKey[key]) {
      const resolvedCharId = toTrimmed(charRow?.char_id) || rawId
      const rawAccountId =
        typeof getAccountId === 'function'
          ? (getAccountId(resolvedName || rawId) ?? (resolvedCharId ? getAccountId(resolvedCharId) : null))
          : null
      const accountId = toTrimmed(rawAccountId) || null
      byKey[key] = {
        character_key: key,
        character_name: resolvedName || rawId,
        char_id: resolvedCharId,
        class_name: toTrimmed(charRow?.class_name),
        account_id: accountId,
        account_display_name: accountId ? (accountDisplayById[accountId] || accountId) : null,
        lootItems: [],
        dkpSpentOnToon: 0,
        lastLootDate: null,
      }
    }
    const cost = parseFloat(row?.cost || 0) || 0
    const raidDate = toTrimmed(row?.date_iso).slice(0, 10) || null
    byKey[key].lootItems.push({
      id: row?.id ?? null,
      item_name: row?.item_name || '—',
      cost,
      date_iso: raidDate,
    })
    byKey[key].dkpSpentOnToon += cost
    if (raidDate && (!byKey[key].lastLootDate || raidDate > byKey[key].lastLootDate)) {
      byKey[key].lastLootDate = raidDate
    }
  }

  const allRecipients = Object.values(byKey)
  const classSet = new Set()
  for (const r of allRecipients) {
    if (r.class_name) classSet.add(r.class_name)
  }
  const classList = [...classSet].sort((a, b) => a.localeCompare(b))

  let list = allRecipients
  if (classFilter) {
    const target = classFilter.toLowerCase()
    list = list.filter((r) => (r.class_name || '').toLowerCase() === target)
  }

  for (const r of list) {
    r.lootItems.sort((a, b) => {
      const da = a.date_iso || ''
      const db = b.date_iso || ''
      if (da !== db) return db.localeCompare(da)
      return (Number(b.id) || 0) - (Number(a.id) || 0)
    })

    const accountId = toTrimmed(r.account_id)
    const accountTotals = accountId ? accountTotalsByAccountId[accountId] : null
    r.accountDkpTotal = accountId
      ? (accountBalanceByAccountId[accountId] ?? accountTotals?.balance ?? 0)
      : 0
    r.accountDkpEarned = accountTotals?.earned ?? null
    r.accountDkpSpent = accountTotals?.spent ?? null

    const charRow = resolveCharacter(r.character_name, r.char_id)
    const lookupChar = {
      char_id: toTrimmed(charRow?.char_id) || toTrimmed(r.char_id),
      name: toTrimmed(charRow?.name) || toTrimmed(r.character_name || r.character_key),
    }
    const hasDirectKey =
      (lookupChar.char_id && Object.prototype.hasOwnProperty.call(spentByKey, lookupChar.char_id)) ||
      (lookupChar.name && Object.prototype.hasOwnProperty.call(spentByKey, lookupChar.name))
    let spent = sumCharacterSpent(spentByKey, lookupChar)
    if (!hasDirectKey && fallbackByMeta) {
      spent =
        (lookupChar.char_id && fallbackByMeta[lookupChar.char_id]) ??
        (lookupChar.name && fallbackByMeta[lookupChar.name]) ??
        0
    }
    r.characterDkpSpentTotal = spent ?? 0
  }

  list.sort((a, b) => {
    if (sortBy === 'accountDkpTotal') {
      const va = a.accountDkpTotal ?? 0
      const vb = b.accountDkpTotal ?? 0
      if (va !== vb) return vb - va
    } else if (sortBy === 'lastLootFirst') {
      const da = a.lastLootDate || ''
      const db = b.lastLootDate || ''
      if (da !== db) return db.localeCompare(da)
    } else {
      const va = months === 0 ? (a.characterDkpSpentTotal ?? 0) : (a.dkpSpentOnToon ?? 0)
      const vb = months === 0 ? (b.characterDkpSpentTotal ?? 0) : (b.dkpSpentOnToon ?? 0)
      if (va !== vb) return vb - va
    }
    return (a.account_display_name || a.character_name || '').localeCompare(
      b.account_display_name || b.character_name || '',
    )
  })

  return { recipients: list, classList }
}
