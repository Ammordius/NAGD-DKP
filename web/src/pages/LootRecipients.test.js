import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const pageSource = readFileSync(new URL('./LootRecipients.jsx', import.meta.url), 'utf8')
const libSource = readFileSync(new URL('../lib/lootRecipients.js', import.meta.url), 'utf8')
const cssSource = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

describe('LootRecipients page regression checks', () => {
  it('fetches paginated assigned loot via raid_loot_history with SWR and drops the 1,000-raid limit note', () => {
    assert.match(libSource, /from\('raid_loot_history'\)/)
    assert.match(libSource, /assigned_char_id\.not\.is\.null,assigned_character_name\.not\.is\.null/)
    assert.match(libSource, /\.order\('id', \{ ascending: true \}\)/)
    assert.match(pageSource, /useSWR/)
    assert.match(pageSource, /fetchAssignedLootForWindow/)
    assert.match(pageSource, /fetchAllCharacterDkpSpent/)
    assert.doesNotMatch(pageSource, /last 1,000 raids/i)
    assert.doesNotMatch(pageSource, /from\('raid_loot_with_assignment'\)/)
  })

  it('preserves persisted view state keys and scroll anchors', () => {
    assert.match(pageSource, /\/loot-recipients:months/)
    assert.match(pageSource, /\/loot-recipients:classFilter/)
    assert.match(pageSource, /\/loot-recipients:sortBy/)
    assert.match(pageSource, /\/loot-recipients:expanded/)
    assert.match(pageSource, /useScrollContentReady/)
    assert.match(pageSource, /data-scroll-anchor=\{r\.character_key\}/)
  })

  it('includes desktop min-width, landscape tuning, and mobile card layout hooks', () => {
    assert.match(pageSource, /className="card loot-recipients-filters"/)
    assert.match(pageSource, /className="loot-recipients-table-wrap"/)
    assert.match(pageSource, /className="loot-recipients-mobile-label"/)
    assert.match(cssSource, /\.loot-recipients-table\s*\{[\s\S]*?min-width:\s*52rem/)
    assert.match(cssSource, /@media \(max-width: 900px\) and \(min-width: 641px\)/)
    assert.match(cssSource, /@media \(max-width: 640px\)[\s\S]*?\.loot-recipients-table tbody tr[\s\S]*?grid-template-areas:/)
  })
})
