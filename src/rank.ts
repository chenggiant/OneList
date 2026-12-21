export function rankBetween(before: string | undefined, after: string | undefined): string {
  if (!before && !after) return 'a'
  if (!before) return '0'
  if (!after) return before + 'z'
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  const first = before ?? ''
  const second = after ?? 'z'.repeat(Math.max(1, first.length + 1))
  let result = ''
  let index = 0
  while (true) {
    const left = index < first.length ? alphabet.indexOf(first[index]) : 0
    const right = index < second.length ? alphabet.indexOf(second[index]) : alphabet.length
    if (right - left > 1) return result + alphabet[Math.floor((left + right) / 2)]
    result += left >= 0 ? alphabet[left] : '0'
    index += 1
    if (index > 64) return result + 'V'
  }
}
