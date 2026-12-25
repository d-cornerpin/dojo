export type Slot = { id: string; seen: number };
// Never record free text, object IDs, filter queries, account details or chat excerpts.
export function restoreSlots(raw: string | null, sections: readonly string[]): Slot[] {
  try {
    const parsed = JSON.parse(raw ?? '[]')
    if (!Array.isArray(parsed)) return []
    const seen = new Set()
    const clean = parsed.filter(item => {
      if (!item || !sections.includes(item.id) || seen.has(item.id) ||
          !Number.isSafeInteger(item.seen) || item.seen < 0) return false
      seen.add(item.id)
      return true
    }).slice(0, 3)
    return normalize(clean)
  } catch { return [] }
}
function normalize(slots: Slot[]) {
  const order = [...slots].sort((a,b) => a.seen - b.seen)
  return slots.map(item => ({ id: item.id, seen: order.indexOf(item) + 1 }))
}
export function visitSlot(slots: Slot[], id: string, sections: readonly string[]) {
  if (!sections.includes(id)) return slots
  const result = normalize(slots)
  let index = result.findIndex(slot => slot.id === id)
  if (index < 0) index = result.length < 3 ? result.length : result.findIndex(slot => slot.seen === 1)
  result[index] = { id, seen: 4 }
  return normalize(result)
}
