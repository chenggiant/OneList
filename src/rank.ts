const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const INDEX = new Map([...ALPHABET].map((character, index) => [character, index]))

function assertRank(value: string, label: string): void {
  if (!value || [...value].some(character => !INDEX.has(character))) {
    throw new Error(`Invalid ${label} rank: ${JSON.stringify(value)}`)
  }
}

function below(upper: string): string {
  const first = INDEX.get(upper[0])!
  if (first > 1) return ALPHABET[Math.floor(first / 2)]
  if (first === 1) return ALPHABET[0] + ALPHABET[ALPHABET.length - 1]
  if (upper.length === 1) throw new Error('Cannot generate a rank before the minimum rank')
  return ALPHABET[0] + below(upper.slice(1))
}

function midpoint(lower: string, upper: string): string {
  let common = 0
  while (common < lower.length && common < upper.length && lower[common] === upper[common]) common += 1
  const prefix = lower.slice(0, common)
  const lowerTail = lower.slice(common)
  const upperTail = upper.slice(common)
  if (!lowerTail) return lower + below(upperTail)
  const left = INDEX.get(lowerTail[0])!
  const right = INDEX.get(upperTail[0])!
  if (right - left > 1) return prefix + ALPHABET[Math.floor((left + right) / 2)]
  return lower + 'a'
}

function above(lower: string): string {
  const last = INDEX.get(lower[lower.length - 1])!
  if (last < ALPHABET.length - 1) {
    return lower.slice(0, -1) + ALPHABET[last + 1]
  }
  return lower + 'a'
}

export function rankBetween(before: string | undefined, after: string | undefined): string {
  if (before !== undefined) assertRank(before, 'lower')
  if (after !== undefined) assertRank(after, 'upper')
  if (before === undefined && after === undefined) return 'a'
  if (before === undefined) return below(after!)
  if (after === undefined) return above(before)
  if (!(before < after)) throw new Error(`Lower rank ${before} must sort before ${after}`)
  return midpoint(before, after)
}
