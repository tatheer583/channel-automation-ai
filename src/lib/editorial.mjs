function words(value) {
  return value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []
}

export function containsPhrase(text, phrase) {
  const query = words(phrase).join(' ')
  return Boolean(query) && (' ' + words(text).join(' ') + ' ').includes(' ' + query + ' ')
}

export function repeatedScript(script, previous) {
  const tokens = words(script)
  if (!tokens.length) return false
  const pairs = tokens.slice(1).map((word, index) => tokens[index] + ' ' + word)
  return previous.some(entry => {
    const other = words(entry)
    if (other.join(' ') === tokens.join(' ')) return true
    if (Math.min(tokens.length, other.length) < 10) return false
    const remaining = new Map()
    for (const pair of pairs) remaining.set(pair, (remaining.get(pair) || 0) + 1)
    let matches = 0
    for (let i = 1; i < other.length; i++) {
      const pair = other[i - 1] + ' ' + other[i]
      if (remaining.get(pair)) {
        matches++
        remaining.set(pair, remaining.get(pair) - 1)
      }
    }
    return matches / Math.max(pairs.length, other.length - 1) >= 0.8
  })
}
