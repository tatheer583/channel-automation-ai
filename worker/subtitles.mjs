function time(seconds) {
  return new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23).replace('.', ',')
}

export function subtitles(alignment) {
  const { characters, character_start_times_seconds: starts, character_end_times_seconds: ends } = alignment
  const cues = []
  let start = 0
  for (let i = 0; i < characters.length; i++) {
    const length = i - start + 1
    const boundary = /[.!?。！？؟۔]/u.test(characters[i]) || (length >= 20 && /\s/u.test(characters[i]))
    if (!boundary && length < 40 && i < characters.length - 1) continue
    const text = characters
      .slice(start, i + 1)
      .join('')
      .replace(/[<>{}]/g, '')
      .replace(/\s+/gu, ' ')
      .trim()
    if (text && ends[i] > starts[start]) {
      cues.push([cues.length + 1, time(starts[start]) + ' --> ' + time(ends[i]), text].join('\n'))
    }
    start = i + 1
  }
  return cues.join('\n\n')
}
