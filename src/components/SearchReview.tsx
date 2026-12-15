import { useState } from 'react'
import { containsPhrase } from '../lib/editorial.mjs'
import './search-review.css'

export function SearchReview({ title, description, initial = '' }: {
  title: string
  description: string
  initial?: string
}) {
  const [phrase, setPhrase] = useState(initial)
  const opening = Array.from(description.trim()).slice(0, 150).join('')
  return <section className="search-review">
    <label>Viewer search phrase
      <input value={phrase} maxLength={100} placeholder="What would someone search for?"
        onChange={event => setPhrase(event.target.value)} />
    </label>
    <small>Title · {title.length}/100</small>
    <strong>{title || 'Enter a video title'}</strong>
    <p>{opening}{opening.length < description.trim().length ? '…' : ''}</p>
    {phrase.trim() && <ul aria-live="polite">
      <li>{containsPhrase(title, phrase) ? '✓ Phrase in title' : 'Consider using the phrase naturally in the title.'}</li>
      <li>{containsPhrase(opening, phrase) ? '✓ Phrase in opening' : 'The first 150 characters don’t mention the phrase.'}</li>
    </ul>}
  </section>
}

export function SearchDemo() {
  const [title, setTitle] = useState('Hunza Valley packing list for spring')
  const [description, setDescription] = useState('Bring layers for cold mornings and warm afternoons. Here’s what fits in one daypack.')
  return <div className="search-demo">
    <div>
      <label>Video title<input maxLength={100} value={title} onChange={event => setTitle(event.target.value)} /></label>
      <label>YouTube description<textarea rows={4} maxLength={4500} value={description} onChange={event => setDescription(event.target.value)} /></label>
    </div>
    <SearchReview title={title} description={description} initial="Hunza Valley" />
  </div>
}
