// The soundtrack: GarageBand's "Disco Delight" players (Apple Loops, free to use in your own soundtracks,
// but not to pass on as loops, so they are read from this Mac and kept out of the project), arranged to the
// cuts, and the small sounds of the page. Only the parts that play Bm7 to E9 are used: the others are in B major.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
const C = createRequire(import.meta.url)('./cues.cjs')
const B = path.join(import.meta.dirname, '.build'), LOOPS = '/Library/Audio/Apple Loops/Apple'
const R = 48000, N = Math.round(C.length * R), beat = 0.5
const stereo = () => [new Float32Array(N), new Float32Array(N)]
const band = stereo(), fx = stereo(), room = stereo()

function load(name) {
  const out = path.join(B, 'loop.wav')
  execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '2', path.join(LOOPS, name + '.caf'), out])
  const b = fs.readFileSync(out)
  fs.rmSync(out)
  const at = b.indexOf('data') + 8, n = Math.floor((b.length - at) / 4), ch = [new Float32Array(n), new Float32Array(n)]
  for (let i = 0; i < n; i++) for (const c of [0, 1]) ch[c][i] = b.readInt16LE(at + i * 4 + c * 2) / 32768
  let sum = 0
  for (let i = 0; i < n; i++) sum += (ch[0][i] ** 2 + ch[1][i] ** 2) / 2
  return { ch, n, rms: Math.sqrt(sum / n) }
}
const L = Object.fromEntries(Object.entries({
  slap: '09 Disco Funk/Disco Delight Slap Bass', keys: '09 Disco Funk/Disco Delight Electric Piano 04', clav: '09 Disco Funk/Disco Delight Clav', lead: '09 Disco Funk/Disco Delight Lead Guitar',
  beat: '09 Disco Funk/Glitter Nights Beat', hats: '09 Disco Funk/Glitter Nights Hi-Hat Topper', fill: '10 Vintage Breaks/Snare Drum Fill 05', fill2: '10 Vintage Breaks/Snare Drum Fill 06',
}).map(([k, v]) => [k, load(v)]))

/** Play a part from one moment to another, always in step with the bars; `db` is how loud it averages. */
function play(part, from, to, db, { pan = 0, send = 0, start = 0 } = {}) {
  const p = L[part], len = Math.round(p.n / (R * beat)) * beat * R, g = 10 ** (db / 20) / p.rms
  const a = Math.round(from * R), z = Math.min(N, Math.round(to * R)), side = [Math.min(1, 1 - pan), Math.min(1, 1 + pan)]
  for (let i = a; i < z; i++) {
    const j = Math.round(((i - start * R) % len + len) % len), edge = Math.min(1, (i - a) / 96, (z - i) / 480)
    for (const c of [0, 1]) { const v = (p.ch[c][j] ?? 0) * g * side[c] * edge; band[c][i] += v; room[c][i] += v * send }
  }
}
// Hate this, hate that: bass and hats alone, then a fill into the answer.
play('slap', 0, 5.75, -19)
play('hats', 0, 5.75, -29.5)
play('clav', 2, 5.75, -27, { pan: .3 })
play('fill', 4, 6, -20, { start: 4, send: .1 })
// The band comes in with the app, and thins out while the agent is thinking.
const A = C.app, Z = C.end - 1, on = { start: A }
play('beat', A, C.sent, -18, on)
play('beat', C.back + .5, Z, -18, on)
play('fill2', C.back - .5, C.back + .5, -23, { start: C.back - 1.5, send: .1 })
play('slap', A, Z, -19.5, on)
play('keys', A, C.sent, -21.5, { ...on, pan: -.15, send: .1 })
play('keys', C.back + .5, Z, -21.5, { ...on, pan: -.15, send: .1 })
play('hats', A, Z, -30.5, on)
for (const [from, to] of [[10, C.sent], [C.back + .5, C.unslop], [C.take + .25, Z]]) play('clav', from, to, -27, { ...on, pan: .35, send: .08 })
for (const [from, to] of [[C.review, C.unslop], [C.file, Z]]) play('lead', from, to, -28.5, { ...on, pan: -.4, send: .15 })
// It stops dead for the joke, and comes back on the punchline for one last bar and a hit.
play('fill2', C.end + 1, C.accept, -21, { start: C.end, send: .15 })
for (const [k, db, pan] of [['beat', -18, 0], ['slap', -19.5, 0], ['keys', -22, -.15], ['clav', -26, .35], ['lead', -28, -.4]]) {
  play(k, Z, Z + .22, db, { pan, send: .7, start: Z })
  play(k, C.accept, C.accept + 2, db, { pan, send: .1, start: C.accept })
  play(k, C.accept + 2, C.accept + 2.24, db + 1, { pan, send: .8, start: C.accept + 2 })
}

// ---- the page
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
const S = (f, t) => Math.sin(2 * Math.PI * f * t)
function put(at, dur, gain, send, f) {
  const s = Math.round(at * R), n = Math.round(dur * R)
  for (let i = 0; i < n && s + i < N; i++) { const v = f(i / R) * gain * Math.min(1, (n - i) / 240); for (const c of [0, 1]) { fx[c][s + i] += v; room[c][s + i] += v * send } }
}
const noise = (at, dur, g, send, tone, env) => { let a = 0; put(at, dur, g, send, (t) => { const x = rnd(); a += tone * (x - a); return (x - a) * env(t) }) }
const tick = (at, g = .05) => { noise(at, .03, g, .1, .5, (t) => Math.exp(-t * 190)); put(at, .04, g * .6, .05, (t) => Math.exp(-t * 130) * S(1250, t)) }
const click = (at) => { tick(at - .01, .16); tick(at + .07, .08) }
const pen = (at, len, g) => noise(at, len, g, .1, .4, (t) => Math.sin(Math.PI * t / len) * (.7 + .3 * S(31, t)))
const thud = (at, g = .35) => put(at, .3, g, .05, (t) => Math.exp(-t * 14) * S(58 - 40 * t, t))
const whoosh = (at, len, g) => { let a = 0; put(at, len, g, .2, (t) => { const e = Math.sin(Math.PI * t / len) ** 2; a += (.03 + .14 * e) * (rnd() - a); return a * e * 3 }) }
for (const at of [C.line, C.word, C.docs, C.app, C.agents]) thud(at)
for (let i = 0; i < 11; i++) { tick(C.word + .15 + i * .1, .1); put(C.word + .15 + i * .1, .05, .06, .1, (t) => Math.exp(-t * 70) * S(300 + i * 35, t)) } // toolbars piling up
for (let i = 0; i < 10; i++) put(C.docs + .12 + i * .11, .09, .07, .2, (t) => Math.exp(-t * 45) * S(700 + (i * 5 % 7) * 90 + 1400 * t, t)) // visitors
whoosh(C.word - .35, .5, .08); whoosh(C.app - .05, .5, .1)
const keysOf = ([at, each], n) => { for (let i = 0; i < n; i++) tick(at + i * each, .06 + .015 * rnd()) }
keysOf(C.u1, 11); keysOf(C.c, 18); keysOf(C.type, 79)
C.marks.forEach(([at]) => pen(at, .35, .07)); pen(C.select[0], .5, .07)
for (const at of [C.pill, C.pick, C.draft, C.sent, C.card, C.bubble, C.chip, C.take, ...C.clicks]) click(at)
for (const at of [C.mode, C.mark, C.ask, C.sent + .1, C.back, C.review, C.unslop, C.look, C.return]) whoosh(at, .7, .08)
for (const at of [C.read, C.search, C.work]) tick(at, .12)
for (const at of [...C.edits, C.return + .5]) pen(at, .25, .15)
for (const at of [C.done, C.said]) put(at, .25, .07, .3, (t) => Math.exp(-t * 14) * (S(988, t) + S(1480, t) * .5)) // finished
whoosh(C.wipe[0], C.wipe[1] - C.wipe[0], .12)
C.names.forEach((at) => pen(at, .14, .08))
thud(C.end, .3); pen(C.strike, .3, .2); pen(C.insert, .22, .16); click(C.accept)

// ---- a small room for what was sent to it, and out
const out = [0, 1].map((c) => {
  const x = room[c], y = new Float32Array(N)
  for (const d of [1557, 1617, 1491, 1422, 1277, 1356, 1188, 1116]) { const n = d + c * 23, b = new Float32Array(n); let j = 0, lp = 0; for (let i = 0; i < N; i++) { const o = b[j]; lp = o * .7 + lp * .3; b[j] = x[i] + lp * .8; y[i] += o * .06; j = (j + 1) % n } }
  for (const d of [556, 225]) { const n = d + c * 23, b = new Float32Array(n); let j = 0; for (let i = 0; i < N; i++) { const o = b[j], v = y[i] + o * .5; b[j] = v; y[i] = o - v * .5; j = (j + 1) % n } }
  return y.map((v, i) => Math.tanh((band[c][i] + fx[c][i] * .8 + v) * 1.25) * Math.min(1, (N - i) / (R * .3)))
})
const buf = Buffer.alloc(44 + N * 4)
buf.write('RIFF', 0); buf.writeUInt32LE(36 + N * 4, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(R, 24); buf.writeUInt32LE(R * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(N * 4, 40)
for (let i = 0; i < N; i++) for (const c of [0, 1]) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, out[c][i])) * 32000), 44 + i * 4 + c * 2)
fs.writeFileSync(path.join(B, 'sound.wav'), buf)
