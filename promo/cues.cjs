// When everything happens, in seconds. 120 beats a minute: a beat is 0.5, a bar is 2.
// The picture (film.html) and the sound (sound.js) both read this, which keeps them together.
const CUES = {
  length: 58.5,
  line: 0, // the whole sentence
  word: 2, // then what each part of it means
  docs: 4,
  app: 6,
  // Suggesting is turned on
  mode: 7.5,
  pill: 8.5,
  pick: 9.5,
  // The writer's own pass: [selected from, to], then [typing starts, seconds a letter]
  mark: 10.5,
  marks: [[11.4, 11.95], [13.75, 14.3]],
  u1: [12.2, 0.07],
  draft: 15,
  c: [15.4, 0.055],
  commented: 16.75,
  // Asking for another
  ask: 17.5,
  type: [18.6, 0.042],
  sent: 22.5,
  read: 23.5,
  search: 24.5,
  back: 26, // out to the page and the chat together
  edits: [27, 28],
  done: 28.75,
  // Going through it
  review: 30,
  card: 31,
  shut: 33.25,
  clicks: [34.25, 35.25, 36.5],
  reject: 36,
  unslop: 37.25,
  select: [38, 38.75],
  bubble: 39.25,
  chip: 40.5,
  look: 40.75, // over to the chat
  work: 42,
  said: 43,
  return: 44.25,
  take: 46.75,
  file: 47.75,
  wipe: [48.5, 49.5],
  agents: 50,
  names: [50.5, 51, 51.5, 52, 52.5],
  end: 53.5,
  strike: 54,
  insert: 54.5,
  accept: 55.5,
  tagline: 56,
}
if (typeof module !== 'undefined') module.exports = CUES
