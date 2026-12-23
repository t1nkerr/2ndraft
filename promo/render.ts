// Turns film.html into a video, a frame at a time. `--at 1,2.5` only takes pictures of those moments.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'
const HERE = import.meta.dirname, B = path.join(HERE, '.build')
const C = createRequire(import.meta.url)('./cues.cjs')
fs.writeFileSync(path.join(B, 'meta.js'), 'const META = ' + fs.readFileSync(path.join(B, 'meta.json'), 'utf8'))
const FPS = 60, total = Math.round(C.length * FPS), at = process.argv[process.argv.indexOf('--at') + 1]
const browser = await chromium.launch({ channel: 'chrome' })
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  page.on('pageerror', (e) => console.error(String(e)))
  await page.goto('file://' + path.join(HERE, 'film.html'))
  await page.evaluate('ready')
  return page
}
if (process.argv.includes('--at')) {
  const page = await open()
  fs.rmSync(path.join(B, 'look'), { recursive: true, force: true })
  fs.mkdirSync(path.join(B, 'look'))
  for (const [i, t] of at.split(',').entries()) { await page.evaluate(`seek(${t})`); await page.screenshot({ path: path.join(B, 'look', `${String(i).padStart(2, '0')}.png`) }) }
} else {
  const workers = 5, size = Math.ceil(total / workers)
  await Promise.all(Array.from({ length: workers }, async (_, w) => {
    const page = await open()
    const enc = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-vf', 'scale=in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int+full_chroma_inp,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709', '-c:v', 'libx264', '-preset', 'fast', '-crf', '13', '-tune', 'animation', '-threads', '2', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', path.join(B, `part${w}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
    const done = new Promise((r) => enc.on('exit', r))
    for (let f = w * size; f < Math.min(total, (w + 1) * size); f++) {
      await page.evaluate(`seek(${f / FPS})`)
      if (!enc.stdin.write(await page.screenshot({ type: 'jpeg', quality: 96 }))) await new Promise((r) => enc.stdin.once('drain', r))
    }
    enc.stdin.end()
    await done
  }))
  fs.writeFileSync(path.join(B, 'parts.txt'), Array.from({ length: workers }, (_, w) => `file 'part${w}.mp4'`).join('\n'))
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-i', path.join(B, 'parts.txt'), '-i', path.join(B, 'sound.wav'), '-c:v', 'copy', '-af', 'loudnorm=I=-15:TP=-3:LRA=11,aresample=48000,alimiter=limit=0.7:level=false', '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', path.join(HERE, '2ndraft.mp4')], { stdio: 'inherit' })
}
await browser.close()
