/** The images among what was dropped. */
export const imagesIn = (data: DataTransfer | null) => Array.from(data?.files ?? []).filter((f) => f.type.startsWith('image/'))
/** The images pasted. Text copied from an app such as Word brings a picture of itself along: there the text is what was meant. */
export const pastedImages = (data: DataTransfer | null) => (data?.types.includes('text/plain') ? [] : imagesIn(data))

const TAKEN = /^image\/(png|jpeg|gif|webp)$/
const LONGEST = 2000
const HEAVIEST = 3_500_000

/** An image as every agent can take it: a common format, and not too large. Most screenshots go as they are. */
async function fit(file: File): Promise<Blob> {
  const pic = await createImageBitmap(file).catch(() => {
    throw new Error(`“${file.name}” is not an image this browser can read.`)
  })
  const scale = Math.min(1, LONGEST / Math.max(pic.width, pic.height))
  if (scale === 1 && TAKEN.test(file.type) && file.size <= HEAVIEST) return file
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(pic.width * scale))
  canvas.height = Math.max(1, Math.round(pic.height * scale))
  const at = canvas.getContext('2d')!
  const as = (type: string) => new Promise<Blob>((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error('The image could not be read.'))), type, 0.9))
  at.drawImage(pic, 0, 0, canvas.width, canvas.height)
  const png = await as('image/png')
  if (png.size <= HEAVIEST) return png
  // JPEG has no transparency: what was see-through becomes white, not black.
  at.globalCompositeOperation = 'destination-over'
  at.fillStyle = '#fff'
  at.fillRect(0, 0, canvas.width, canvas.height)
  return as('image/jpeg')
}

/** Hand an image to the server for a chat message. Returns the name it is kept under. */
export async function keepImage(file: File): Promise<string> {
  const body = await fit(file)
  const res = await fetch('/api/chat-image', { method: 'POST', headers: { 'Content-Type': body.type }, body })
  const said = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(said.error || 'The image could not be added.')
  return said.name
}

/** Hand any other file to the server. A document of the open folder comes back as that, everything else as the name its copy is kept under. */
export async function keepFile(file: File): Promise<{ name?: string; doc?: string }> {
  const res = await fetch(`/api/chat-file?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file })
  if (res.status === 413) throw new Error(`“${file.name}” is too large. The limit is 100 MB.`)
  const said = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(said.error || `“${file.name}” could not be added.`)
  return said
}

export const imageUrl = (name: string) => `/chat-image/${name}`
