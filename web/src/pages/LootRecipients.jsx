import { useEffect, useState, useMemo } from 'react'
import { Link } from 'react-router-dom'
import useSWR from 'swr'
import { supabase } from '../lib/supabase'
import { useCharToAccountMap } from '../lib/useCharToAccountMap'
import { usePersistedState } from '../lib/usePersistedState'
import { useScrollContentReady } from '../lib/routeScrollView'
import AssignedLootDisclaimer from '../components/AssignedLootDisclaimer'
import ItemLink from '../components/ItemLink'
import { getDkpMobLoot, getRaidItemSources } from '../lib/staticData'
import { useDkpData } from '../lib/dkpLeaderboard'
import { formatAccountCharacter } from '../lib/formatAccountCharacter'
import {
  MONTHS_OPTIONS,
  buildLootRecipients,
  fetchAllCharacterDkpSpent,
  fetchAssignedLootForWindow,
} from '../lib/lootRecipients'

function buildItemIdMap(mobLoot) {
  const map = {}
  if (!mobLoot || typeof mobLoot !== 'object') return map
  Object.values(mobLoot).forEach((entry) => {
    (entry?.loot || []).forEach((item) => {
      if (item?.name && item?.item_id != null) {
        const key = item.name.trim().toLowerCase()
        if (map[key] == null) map[key] = item.item_id
      }
    })
  })
  return map
}

function buildRaidItemNameToId(raidSources) {
  const map = {}
  if (!raidSources || typeof raidSources !== 'object') return map
  Object.entries(raidSources).forEach(([id, entry]) => {
    const name = entry?.name && typeof entry.name === 'string' ? entry.name.trim() : null
    if (name) {
      const key = name.toLowerCase()
      const numId = Number(id)
      if (!Number.isNaN(numId) && map[key] == null) map[key] = numId
    }
  })
  return map
}

const LOOT_COLLAPSE_THRESHOLD = 5
const SWR_OPTIONS = {
  dedupingInterval: 60_000,
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  keepPreviousData: true,
}

function normalizeExpandedKeys(raw) {
  if (!Array.isArray(raw)) return []
  return raw.filter((key) => typeof key === 'string' && key).slice(0, 500)
}

export default function LootRecipients() {
  const {
    getAccountId,
    accounts: mapAccounts,
    characters: mapCharacters,
  } = useCharToAccountMap()
  const [months, setMonths] = usePersistedState('/loot-recipients:months', 6)
  const [classFilter, setClassFilter] = usePersistedState('/loot-recipients:classFilter', '')
  const [sortBy, setSortBy] = usePersistedState('/loot-recipients:sortBy', 'accountDkpTotal') // 'accountDkpTotal' | 'dkpSpentToon' | 'lastLootFirst'
  const [expandedLootRows, setExpandedLootRows] = usePersistedState(
    '/loot-recipients:expanded',
    [],
    normalizeExpandedKeys,
  )

  const {
    accountBalanceByAccountId,
    accountTotalsByAccountId,
    charData,
    accData,
    isLoading: dkpLoading,
    error: dkpError,
  } = useDkpData() // same cache as the DKP page Balance column

  const {
    data: loot,
    error: lootError,
    isLoading: lootLoading,
    isValidating: lootValidating,
  } = useSWR(
    ['loot-recipients-loot', months],
    ([, windowMonths]) => fetchAssignedLootForWindow(supabase, windowMonths),
    SWR_OPTIONS,
  )

  const {
    data: characterDkpSpent,
    error: spentError,
    isLoading: spentLoading,
  } = useSWR(
    'character-dkp-spent-all',
    () => fetchAllCharacterDkpSpent(supabase),
    {
      dedupingInterval: 60_000,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  )

  const initialLoading = !loot && (lootLoading || dkpLoading || spentLoading)
  const isUpdatingWindow = Boolean(loot && (lootLoading || lootValidating))
  const errorMessage = lootError?.message || spentError?.message || dkpError || ''
  useScrollContentReady(!initialLoading && !lootLoading)

  const [mobLoot, setMobLoot] = useState(null)
  const [raidItemSources, setRaidItemSources] = useState(null)

  useEffect(() => {
    Promise.all([getDkpMobLoot(), getRaidItemSources()]).then(([mob, raid]) => {
      setMobLoot(mob)
      setRaidItemSources(raid)
    })
  }, [])

  const itemIdMap = useMemo(() => {
    const fromMob = buildItemIdMap(mobLoot)
    const fromRaid = buildRaidItemNameToId(raidItemSources)
    return { ...fromRaid, ...fromMob }
  }, [mobLoot, raidItemSources])

  const characters = useMemo(
    () => (charData?.length ? charData : mapCharacters),
    [charData, mapCharacters],
  )
  const accounts = useMemo(
    () => (accData?.length ? accData : mapAccounts),
    [accData, mapAccounts],
  )

  const { recipients, classList } = useMemo(
    () => buildLootRecipients({
      loot: loot || [],
      characters,
      accounts,
      getAccountId,
      accountBalanceByAccountId,
      accountTotalsByAccountId,
      characterDkpSpent: characterDkpSpent || {},
      classFilter,
      sortBy,
      months,
    }),
    [
      loot,
      characters,
      accounts,
      getAccountId,
      accountBalanceByAccountId,
      accountTotalsByAccountId,
      characterDkpSpent,
      classFilter,
      sortBy,
      months,
    ],
  )

  const windowHeading = months === 0
    ? 'all time'
    : `last ${months} ${months === 1 ? 'month' : 'months'}`

  if (initialLoading) return <div className="container">Loading…</div>
  if (errorMessage && !loot) {
    return (
      <div className="container">
        <span className="error">{errorMessage}</span> <Link to="/">← Home</Link>
      </div>
    )
  }

  return (
    <div className="container">
      <p><Link to="/">← Home</Link></p>
      <h1>Character History</h1>
      <p style={{ color: '#a1a1aa', marginBottom: '1rem' }}>
        Characters who received loot {months === 0 ? '(all time)' : `in the last ${months} month${months !== 1 ? 's' : ''}`}. Loot and DKP spent are for this window. DKP balance is the account&apos;s current balance (earned minus spent), the same number as Balance on the DKP page.
      </p>
      {errorMessage && (
        <p className="error" role="alert" style={{ marginBottom: '1rem' }}>{errorMessage}</p>
      )}
      <div className="card loot-recipients-filters">
        <label className="loot-recipients-filter">
          <span>Window:</span>
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            {MONTHS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </label>
        <label className="loot-recipients-filter">
          <span>Class:</span>
          <select value={classFilter} onChange={(e) => setClassFilter(e.target.value)}>
            <option value="">All classes</option>
            {classList.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="loot-recipients-filter">
          <span>Sort by:</span>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            <option value="accountDkpTotal">DKP balance (default)</option>
            <option value="dkpSpentToon">DKP spent on character</option>
            <option value="lastLootFirst">Most recent loot first</option>
          </select>
        </label>
      </div>
      <div className="card">
        <p style={{ color: '#a1a1aa', fontSize: '0.875rem', marginTop: 0 }}>
          Showing <strong>{recipients.length}</strong> character{recipients.length !== 1 ? 's' : ''}{classFilter ? ` (${classFilter})` : ''}. Sorted by {sortBy === 'accountDkpTotal' ? 'DKP balance' : sortBy === 'lastLootFirst' ? 'most recent loot first' : 'DKP spent on character'} (desc).
          {isUpdatingWindow && <span style={{ marginLeft: '0.5rem', color: '#e4e4e7' }}>Updating…</span>}
        </p>
        <AssignedLootDisclaimer />
        <div className="loot-recipients-table-wrap">
          <table className="loot-recipients-table">
            <colgroup>
              <col className="col-account" />
              <col className="col-class" />
              <col className="col-loot" />
              <col className="col-window" />
              <col className="col-char" />
              <col className="col-account-dkp" />
            </colgroup>
            <thead>
              <tr>
                <th>Account (Character)</th>
                <th>Class</th>
                <th>Loot received ({windowHeading})</th>
                <th className="num">
                  <span>DKP spent</span>
                  <br />
                  (window)
                </th>
                <th className="num">
                  <span>Character DKP</span>
                  <br />
                  (all time)
                </th>
                <th
                  className="num"
                  title="Current balance for the whole account: DKP earned minus DKP spent, including adjustments. Same number as Balance on the DKP page. Every character on the account shares it."
                >
                  <span>DKP balance</span>
                  <br />
                  (current)
                </th>
              </tr>
            </thead>
            <tbody>
              {recipients.map((r) => {
                const accountTo = r.account_id ? `/accounts/${r.account_id}` : null
                const characterTo = `/characters/${encodeURIComponent(r.character_name)}`
                const lootCount = r.lootItems.length
                const showCollapsed = lootCount > LOOT_COLLAPSE_THRESHOLD && !expandedLootRows.includes(r.character_key)
                const toggleLoot = () => {
                  setExpandedLootRows((prev) => {
                    const list = Array.isArray(prev) ? prev : []
                    if (list.includes(r.character_key)) return list.filter((key) => key !== r.character_key)
                    return [...list, r.character_key]
                  })
                }
                const balanceTitle =
                  r.accountDkpEarned == null
                    ? 'Current account balance (earned minus spent), same as Balance on the DKP page'
                    : `Current account balance ${Number(r.accountDkpTotal ?? 0).toFixed(0)} (earned ${Number(r.accountDkpEarned).toFixed(0)} minus spent ${Number(r.accountDkpSpent ?? 0).toFixed(0)}). Same as Balance on the DKP page.`
                return (
                  <tr key={r.character_key} data-scroll-anchor={r.character_key}>
                    <td className="loot-recipients-account">
                      {accountTo ? (
                        (() => {
                          const label = formatAccountCharacter(r.account_display_name || r.account_id, r.character_name)
                          const same = (r.account_display_name || r.account_id || '').trim() === (r.character_name || '').trim()
                          if (same) {
                            return <Link to={accountTo}>{label}</Link>
                          }
                          return (
                            <>
                              <Link to={accountTo}>{r.account_display_name || r.account_id}</Link>{' '}
                              (<Link to={characterTo}>{r.character_name}</Link>)
                            </>
                          )
                        })()
                      ) : (
                        <Link to={characterTo}>{r.character_name}</Link>
                      )}
                    </td>
                    <td className="loot-recipients-class">{r.class_name || '—'}</td>
                    <td className="loot-list">
                      <span className="loot-recipients-mobile-label">
                        Loot received ({windowHeading})
                      </span>
                      {lootCount === 0 ? '—' : showCollapsed ? (
                        <button type="button" className="loot-recipients-toggle" onClick={toggleLoot}>
                          {lootCount} items (click to expand)
                        </button>
                      ) : (
                        <>
                          {lootCount > LOOT_COLLAPSE_THRESHOLD && (
                            <button
                              type="button"
                              className="loot-recipients-toggle loot-recipients-toggle--collapse"
                              onClick={toggleLoot}
                            >
                              Collapse
                            </button>
                          )}
                          <ul className="loot-recipients-items">
                            {r.lootItems.map((it, i) => {
                              const itemId = itemIdMap[(it.item_name || '').trim().toLowerCase()] ?? null
                              return (
                                <li key={it.id ?? i}>
                                  <ItemLink itemName={it.item_name} itemId={itemId}>{it.item_name}</ItemLink>
                                  {it.cost != null && it.cost !== '' && (
                                    <span className="loot-recipients-cost"> ({it.cost} DKP)</span>
                                  )}
                                </li>
                              )
                            })}
                          </ul>
                        </>
                      )}
                    </td>
                    <td className="num loot-recipients-window">
                      <span className="loot-recipients-mobile-label">Window DKP</span>
                      <span className="loot-recipients-num-val">{Number(r.dkpSpentOnToon || 0).toFixed(0)}</span>
                    </td>
                    <td className="num loot-recipients-char">
                      <span className="loot-recipients-mobile-label">Char (all time)</span>
                      <span className="loot-recipients-num-val">{Number(r.characterDkpSpentTotal ?? 0).toFixed(0)}</span>
                    </td>
                    <td className="num loot-recipients-balance" title={balanceTitle}>
                      <span className="loot-recipients-mobile-label">DKP balance</span>
                      <span className="loot-recipients-num-val">{Number(r.accountDkpTotal ?? 0).toFixed(0)}</span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
