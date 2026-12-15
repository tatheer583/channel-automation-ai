// Keep character boundaries from ElevenLabs even when the spoken text is normalized.
export function voicePhrases(alignment) {
  const { characters, character_start_times_seconds: starts, character_end_times_seconds: ends } = alignment
  const phrases = []
  let phrase = []
  let word
  function flush() {
    if (phrase.length) phrases.push(phrase)
    phrase = []
  }
  for (let i = 0; i <= characters.length; i++) {
    const char = characters[i]
    if (char && !/\s/u.test(char)) {
      word ??= { text: '', start: starts[i], end: ends[i] }
      word.text += char.replace(/[{}\\]/g, '')
      word.end = ends[i]
      continue
    }
    if (!word) continue
    const last = phrase.at(-1)
    if (last && (word.start - last.end > 0.36 || phrase.map(w => w.text).join(' ').length + word.text.length > 25)) flush()
    if (word.text && Number.isFinite(word.start) && Number.isFinite(word.end) && word.end > word.start) phrase.push(word)
    if (phrase.length >= 5 || /[.!?؟۔。！،,]$/u.test(word.text)) flush()
    word = undefined
  }
  flush()
  return phrases
}

function stamp(seconds) {
  return new Date(Math.round(seconds * 100) * 10).toISOString().slice(12, 22)
}

export function animatedCaptions(phrases, motion) {
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 720', 'PlayResY: 1280', 'WrapStyle: 0',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Voice,Arial,' + (motion ? 68 : 52) + ',&H00FFFFFF,&H00FFFFFF,&H00201910,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,5,65,65,0,1',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]
  for (const phrase of phrases) {
    for (const [index, word] of phrase.entries()) {
      const end = phrase[index + 1]?.start ?? word.end
      const text = phrase.map((item, i) =>
        i === index ? '{\\c&HACFF78&}' + item.text + '{\\c&HFFFFFF&}' : item.text
      ).join(' ')
      const position = motion ? '{\\pos(360,595)}' : '{\\pos(360,910)}'
      lines.push('Dialogue: 0,' + stamp(word.start) + ',' + stamp(end) + ',Voice,,0,0,0,,' + position + text)
    }
  }
  return lines.join('\n')
}

export function timedShots(phrases, seconds) {
  if (!phrases.length) return ''
  const cues = phrases.map(group => ({
    atSeconds: Number((15 * group[0].start / seconds).toFixed(2)),
    phrase: group.map(word => word.text).join(' '),
  }))
  return '\nAlign the silent visual action to this 15-second narration timeline. Show the subject of each phrase at its cue. Keep shots continuous where useful. No text or speech. ' + JSON.stringify(cues)
}
