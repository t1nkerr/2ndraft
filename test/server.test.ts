import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { userText } from '../server/harness/util'
import { findBin, start, within } from '../server/platform'
import { connect, startApp, type App } from './app'

const WIN = process.platform === 'win32'
let app: App
const file = (rel: string) => path.join(app.folder, rel)

before(async () => {
  app = await startApp({ 'First.md': '# First\n', 'sub/deep/Note.md': 'one\n', 'crlf.md': '\ufeff# Title\r\n\r\nBody\r\n', 'page.html': '<p>hi</p>' })
})
after(() => app.stop())

test('lists the folder with forward slashes', async () => {
  const { json } = await app.api('/api/state')
  assert.deepEqual(json.tree.map((n: any) => n.path), ['sub', 'crlf.md', 'First.md'])
  assert.equal(json.docs, 3)
  assert.deepEqual((await app.api('/api/ls?dir=sub/deep')).json.entries.map((n: any) => n.path), ['sub/deep/Note.md'])
  assert.deepEqual((await app.api('/api/find?q=note')).json.results.map((n: any) => n.path), ['sub/deep/Note.md'])
})

test('finds the installed agent and no other', async () => {
  const { json } = await app.api('/api/state')
  assert.deepEqual(json.agents.filter((a: any) => a.available).map((a: any) => a.id), ['codex'])
})

test('makes, renames and trashes documents', async () => {
  assert.equal((await app.api('/api/file', { path: 'new/Draft' })).json.path, 'new/Draft.md')
  assert.equal((await app.api('/api/rename', { from: 'new/Draft.md', to: 'new/draft.md' })).status, 200)
  assert.deepEqual(fs.readdirSync(file('new')), ['draft.md'])
  assert.equal((await app.api('/api/rename', { from: 'new/draft.md', to: 'First.md' })).status, 400)
  const gone = await app.api('/api/delete', { path: 'new/draft.md' })
  assert.equal(gone.status, 200, JSON.stringify(gone.json))
  assert.ok(!fs.existsSync(file('new/draft.md')))
})

test('refuses names Windows cannot keep', { skip: !WIN }, async () => {
  for (const name of ['What now?.md', 'First.md:hidden.md', 'con.md', 'a/b|c.md']) assert.equal((await app.api('/api/file', { path: name })).status, 400, name)
})

test('stays inside the folder', async () => {
  assert.equal((await app.api('/api/file', { path: '../out.md' })).status, 400)
  assert.equal(within(app.folder, path.dirname(app.folder)), null)
  assert.equal(within(app.folder, app.folder + '2'), null)
})

test('turns away other websites, and keeps web pages from acting as 2ndraft', async () => {
  assert.equal((await app.api('/api/state', undefined, { origin: 'https://example.com' })).status, 403)
  assert.equal((await app.api('/api/state', undefined, { origin: 'http://localhost:3000' })).status, 403)
  assert.equal((await app.api('/api/state', undefined, { origin: `http://127.0.0.1:${app.port}` })).status, 200)
  const page = await fetch(`${app.url}/ws-file/page.html`)
  assert.match(page.headers.get('content-security-policy') ?? '', /^sandbox/)
})

test('browses folders', async () => {
  const { json } = await app.api('/api/dirs?path=' + encodeURIComponent(app.folder))
  assert.deepEqual(json.dirs.map((d: any) => d.name).filter((n: string) => n !== 'new'), ['sub'])
  assert.equal(json.recents[0].parent, path.dirname(app.folder))
  if (WIN) {
    assert.ok(json.places.some((p: any) => p.path === 'C:\\'))
    assert.equal((await app.api('/api/dirs?path=c:')).json.path, 'C:\\')
  }
})

test('keeps the line endings of a file', async () => {
  const w = await connect(app)
  w.send({ t: 'open', path: 'crlf.md' })
  const opened = await w.next('opened')
  assert.equal(opened.markdown, '# Title\n\nBody\n')
  w.send({ t: 'save', path: 'crlf.md', markdown: '# Title\n\nBody, longer\n', sidecar: { syncedHash: opened.fileHash } as any })
  await w.next('saved')
  assert.equal(fs.readFileSync(file('crlf.md'), 'utf8'), '\ufeff# Title\r\n\r\nBody, longer\r\n')
  // Another program's edit arrives; our own save did not come back as one.
  fs.writeFileSync(file('crlf.md'), '\ufeff# Title\r\n\r\nOutside\r\n')
  assert.equal((await w.next('external')).markdown, '# Title\n\nOutside\n')
  w.close()
})

test('counts waiting suggestions by path in the folder', async () => {
  const w = await connect(app)
  w.send({ t: 'open', path: 'sub/deep/Note.md' })
  const { fileHash } = await w.next('opened')
  w.send({ t: 'save', path: 'sub/deep/Note.md', markdown: 'two\n', sidecar: { syncedHash: fileHash, pending: 2 } as any })
  await w.next('review', (m) => m.counts['sub/deep/Note.md'] === 2)
  w.close()
})

const chatSend = (chat: string, text: string) => ({ t: 'chat.send' as const, chat, path: null, others: [], text, events: [] })

test('talks to an agent, and renames the chat', async () => {
  const w = await connect(app)
  w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
  const { session } = await w.next('chat.state')
  // Characters a Windows shell would act on.
  const text = 'say "hi" & echo %PATH% | more > x\nsecond line ü 你好'
  w.send(chatSend(session.id, text))
  const done = await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 1)
  assert.equal((done.chat.messages[1].parts![0] as any).text, `Heard: ${text}`)
  w.send({ t: 'chat.rename', chat: done.session.id, title: 'My  chat' })
  assert.equal((await w.next('chat.state', (m) => m.session.title === 'My chat')).session.named, true)
  const listed = (await app.api('/api/sessions')).json.sessions
  assert.equal(listed.find((s: any) => s.id === done.session.id).title, 'My chat')
  // The next message keeps the name.
  w.send(chatSend(done.session.id, 'again'))
  assert.equal((await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 3)).session.title, 'My chat')
  w.close()
})

test('keeps the name given before the first message', async () => {
  const w = await connect(app)
  w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
  const { session } = await w.next('chat.state')
  w.send({ t: 'chat.rename', chat: session.id, title: 'Named early' })
  await w.next('chat.state', (m) => m.session.title === 'Named early')
  w.send(chatSend(session.id, 'hello'))
  assert.equal((await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 1)).session.title, 'Named early')
  w.close()
})

test('a name given here never reaches the agent', async () => {
  const w = await connect(app)
  w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
  const { session } = await w.next('chat.state')
  w.send({ t: 'chat.rename', chat: session.id, title: 'Zebra' })
  await w.next('chat.state', (m) => m.session.title === 'Zebra')
  // Both when a session is begun and when it is taken up again.
  let id = session.id
  for (const count of [1, 3]) {
    w.send(chatSend(id, 'SHOW'))
    const done = await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > count)
    const given = (done.chat.messages.at(-1)!.parts![0] as any).text
    assert.match(given, /"args":\[.*SHOW/s)
    assert.doesNotMatch(given, /Zebra/)
    id = done.session.id
  }
  w.close()
})

test('an agent is told what is open by its full path, and which comment to answer', async () => {
  const w = await connect(app)
  for (const path of ['First.md', 'crlf.md']) w.send({ t: 'open', path })
  await w.next('opened', (m) => m.path === 'crlf.md')
  w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
  let { session } = await w.next('chat.state')
  const told = async (more: object) => {
    w.send({ ...chatSend(session.id, 'SHOW'), path: 'First.md', others: ['crlf.md'], selection: { text: 'First', block: '' }, ...more })
    // The editor is asked for the text of the document in view.
    const { id } = await w.next('rpc', (m) => m.method === 'getMarkdown')
    w.send({ t: 'rpc.result', id, ok: true, result: { markdown: '# First\n' } })
    const done = await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.at(-1)?.role === 'assistant' && m.chat.messages.length > seen)
    session = done.session
    seen = done.chat.messages.length
    return JSON.parse((done.chat.messages.at(-1)!.parts![0] as any).text).prompt as string
  }
  let seen = 1
  const first = await told({})
  assert.ok(first.endsWith(`\nIn view: ${file('First.md')}\n<selected_text>\nFirst\n</selected_text>\n</second_draft>\n\n<user_message>\nSHOW\n</user_message>`), first)
  assert.equal(
    await told({ kind: 'comment', thread: 'c1' }),
    `<second_draft>\nIn view: ${file('First.md')}\n<selected_text>\nFirst\n</selected_text>\nThe user left the comment below on the selected text. Answer under it, not in the chat: use the comment tool with reply_to "c1".\n</second_draft>\n\n<comment id="c1">\nSHOW\n</comment>`,
  )
  // What the user did with its suggestions is said once.
  const event = { action: 'accepted', by: 'codex', doc: 'First.md', deleted: 'a', inserted: 'b' }
  assert.match(await told({ events: [event, { ...event, action: 'rejected' }] }), /\nSince your last turn: the user accepted 1 of your suggestions; the user rejected 1 of your suggestions\n/)
  assert.doesNotMatch(await told({}), /Since your last turn/)
  w.close()
})

/** What a chat says, a line for each message. */
const said = (m: { chat: { messages: any[] } }) => m.chat.messages.map((x) => `${x.role}: ${x.text ?? x.parts.map((p: any) => p.text).join(' | ')}`)
const steer = (chat: string, id: string, text: string) => ({ t: 'chat.steer' as const, chat, id, path: null, others: [], text })

for (const agent of ['codex', 'agy', 'kimi', 'pi'] as const)
  test(`${agent} takes a message while it works`, async () => {
    const own = agent === 'codex' ? app : await startApp({ 'a.md': 'a' }, agent)
    try {
      const w = await connect(own)
      w.send({ t: 'chat.open', tab: 't1', fresh: true, agent })
      const { session } = await w.next('chat.state')
      w.send(chatSend(session.id, 'LISTEN'))
      // An agent may get its id only once it has begun.
      const to = agent === 'codex' ? (await w.next('chat.moved', (m) => m.from === session.id)).to : (await w.next('chat.msg', (m) => !!m.msg.parts?.length)).session
      if (agent === 'codex') await w.next('chat.msg', (m) => !!m.msg.parts?.length)
      w.send(steer(to, 'm1', 'go left'))
      const done = await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 2)
      for (const m of done.chat.messages) m.parts &&= m.parts.filter((p) => p.type === 'text')
      // What it said before stays above the message, and what it says after goes below.
      assert.deepEqual(said(done), ['user: LISTEN', 'assistant: Listening.', 'user: go left', 'assistant: Steered: go left'])
      assert.equal(done.chat.messages[2].id, 'm1')
      // Too late: it is given back, and nothing is shown.
      w.send(steer(to, 'm2', 'too late'))
      await w.next('chat.unsteered', (m) => m.id === 'm2')
      w.close()
      // Stopped while it works, with a message still waiting where the agent takes it only between steps.
      const v = await connect(own)
      v.send({ t: 'chat.open', tab: 't2', fresh: true, agent })
      const again = (await v.next('chat.state')).session
      v.send(chatSend(again.id, agent === 'kimi' ? 'LISTEN LONG' : 'LISTEN'))
      const { session: id } = await v.next('chat.msg', (m) => !!m.msg.parts?.some((p) => p.type === (agent === 'kimi' ? 'tool' : 'text')))
      if (agent === 'kimi') {
        v.send(steer(id, 'm3', 'never mind'))
        // Long enough for the message to be waiting on the step.
        await new Promise((r) => setTimeout(r, 300))
      }
      v.send({ t: 'chat.stop', chat: id })
      if (agent === 'kimi') await v.next('chat.unsteered', (m) => m.id === 'm3')
      const stopped = await v.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 2)
      assert.equal(stopped.chat.messages.at(-1)!.text, 'Stopped.')
      assert.ok(!stopped.chat.messages.some((m) => m.id === 'm3'))
      v.close()
    } finally {
      if (own !== app) await own.stop()
    }
  })

test('a Codex that only takes one message still answers it', async () => {
  const own = await startApp({ 'a.md': 'a', '.old-codex': '' })
  try {
    const w = await connect(own)
    w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
    const { session } = await w.next('chat.state')
    w.send(chatSend(session.id, 'LISTEN'))
    const { to } = await w.next('chat.moved', (m) => m.from === session.id)
    w.send(steer(to, 'm1', 'go left'))
    await w.next('chat.unsteered', (m) => m.id === 'm1')
    assert.deepEqual(said(await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 1)), ['user: LISTEN', 'assistant: Listening. | Steered: nobody'])
    w.close()
  } finally {
    await own.stop()
  }
})

test('an agent is told where the files sent to it are', async () => {
  const put = async (name: string, body: string) => (await fetch(`${app.url}/api/chat-file?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body })).json()
  const kept: string[] = []
  for (const [name, body] of [['Q3 数据.csv', 'a,b\n1,2\n'], ['../../up.txt', 'x'], ['empty.json', '']]) kept.push((await put(name, body)).name)
  // One of the folder's own documents is not copied, but only when it is the same.
  assert.deepEqual(await put('Note.md', fs.readFileSync(file('sub/deep/Note.md'), 'utf8')), { doc: 'sub/deep/Note.md' })
  kept.push((await put('Note.md', 'another')).name)
  const w = await connect(app)
  w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
  const { session } = await w.next('chat.state')
  w.send({ ...chatSend(session.id, 'SHOW'), files: [...kept, '../settings.json', 'x/..'] })
  const done = await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 1)
  const { prompt } = JSON.parse((done.chat.messages[1].parts![0] as any).text)
  const paths: string[] = /<attached_files>\n([^]*)\n<\/attached_files>/.exec(prompt)![1].split('\n')
  assert.deepEqual(paths.map((p) => path.basename(p)), ['Q3 数据.csv', '.._.._up.txt'.replace(/^\.+/, ''), 'empty.json', 'Note.md'])
  assert.deepEqual(paths.map((p) => fs.readFileSync(p, 'utf8')), ['a,b\n1,2\n', 'x', '', 'another'])
  for (const p of paths) assert.ok(p.startsWith(path.join(app.data, 'files')), p)
  w.close()
})

test('stopping an agent stops what it started', async () => {
  const w = await connect(app)
  w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
  const { session } = await w.next('chat.state')
  const note = path.join(app.data, 'pids.json')
  w.send(chatSend(session.id, `WAIT ${note}`))
  for (let i = 0; i < 200 && !fs.existsSync(note); i++) await new Promise((r) => setTimeout(r, 50))
  await new Promise((r) => setTimeout(r, 200))
  const pids: number[] = JSON.parse(fs.readFileSync(note, 'utf8'))
  // The session has its real id once the agent has begun.
  const moved = await w.next('chat.moved', (m) => m.from === session.id)
  w.send({ t: 'chat.stop', chat: moved.to })
  await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.some((x) => x.text === 'Stopped.'))
  await new Promise((r) => setTimeout(r, 500))
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), `${pid} still runs`)
  w.close()
})

// On the test machines the real ones are installed with npm first. They are not signed in, but can say their version.
const expected = (process.env.EXPECT_AGENTS ?? '').split(',').filter(Boolean)
test('starts the agents installed here', { skip: !expected.length && 'EXPECT_AGENTS names none' }, async () => {
  for (const name of expected) {
    const bin = findBin(name)
    assert.ok(bin, `${name} was not found`)
    const child = start(bin, ['--version'], app.folder)
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.stdin.end()
    const code = await new Promise((resolve, reject) => child.on('close', resolve).on('error', reject))
    assert.equal(code, 0, name)
    assert.match(out, /\d+\.\d+/, name)
  }
})

test('works at medium effort unless another is picked, or there is no medium', async () => {
  const { effortFor } = await import('../shared/types')
  const model = { id: 'm', name: 'M', efforts: ['low', 'medium', 'high'], effort: 'high' }
  assert.equal(effortFor(model), 'medium')
  assert.equal(effortFor(model, 'high'), 'high')
  assert.equal(effortFor({ ...model, efforts: ['low', 'high'] }), 'high')
})

test('gives the sessions as they last were without asking again', async () => {
  const w = await connect(app)
  w.send({ t: 'chat.open', tab: 't1', fresh: true, agent: 'codex' })
  const { session } = await w.next('chat.state')
  w.send(chatSend(session.id, 'Kept for later'))
  const done = await w.next('chat.state', (m) => !m.chat.running && m.chat.messages.length > 1)
  w.close()
  const now = (await app.api('/api/sessions')).json.sessions
  assert.ok(now.some((s: any) => s.id === done.session.id))
  assert.deepEqual((await app.api('/api/sessions?last=1')).json.sessions, now)
})

test('shows the hidden folders that were chosen, and no others', async () => {
  const own = await startApp({ 'a.md': 'a', '.claude/skills/x/SKILL.md': 'x', '.cache/c.md': 'c', '.bare/x.txt': 't', '.git/g.md': 'g', 'sub/.codex/y.md': 'y' })
  try {
    const top = async () => (await own.api('/api/state')).json.tree.map((n: any) => n.path)
    const find = async () => (await own.api('/api/find?q=skill')).json.results.map((n: any) => n.path)
    // Offered: those with documents, wherever they are, but never Git's own.
    assert.deepEqual((await own.api('/api/hidden')).json.folders, ['.cache', '.claude', '.codex'])
    assert.deepEqual(await top(), ['sub', 'a.md'])
    assert.deepEqual(await find(), [])
    assert.equal((await own.api('/api/settings', { folders: ['.claude', '.git'] })).status, 200)
    assert.deepEqual(await top(), ['.claude', 'sub', 'a.md'])
    assert.deepEqual(await find(), ['.claude/skills/x/SKILL.md'])
    assert.equal((await own.api('/api/settings', { folders: ['../x'] })).status, 400)
    assert.equal((await own.api('/api/settings', { folders: [] })).status, 200)
    assert.deepEqual(await top(), ['sub', 'a.md'])
  } finally {
    await own.stop()
  }
})

test('still shows the chosen hidden folders when started again', async () => {
  const own = await startApp({ 'a.md': 'a', '.claude/b.md': 'b', '.cache/c.md': 'c' }, false, { folders: ['.claude'] })
  try {
    assert.deepEqual((await own.api('/api/state')).json.tree.map((n: any) => n.path), ['.claude', 'a.md'])
  } finally {
    await own.stop()
  }
})

test('keeps settings, and turns down what is not one', async () => {
  const asks = [{ id: 'a', name: 'House style', more: 'Short words.' }]
  assert.deepEqual((await app.api('/api/settings')).json, {})
  assert.equal((await app.api('/api/settings', { asks })).status, 200)
  assert.equal((await app.api('/api/settings', { keys: { bold: '⌘Y' } })).status, 200)
  assert.equal((await app.api('/api/settings', { keys: { bold: 1 } })).status, 400)
  assert.equal((await app.api('/api/settings', { asks: 'x' })).status, 400)
  assert.equal((await app.api('/api/settings', { docAsks: [{ id: 'b' }] })).status, 400)
  assert.equal((await app.api('/api/settings', { docAsks: asks })).status, 200)
  assert.deepEqual((await app.api('/api/settings')).json, { asks, keys: { bold: '⌘Y' }, docAsks: asks })
})

test('leaves hidden instructions out when a session is read back', () => {
  const note = '<second_draft>\nIn view: a.md\n<instructions>\nShort words.\n</instructions>\n</second_draft>\n\nHouse style'
  assert.equal(userText(note)?.text, 'House style')
  const sent = (tag: string, end: string) => userText(`<second_draft>\nIn view: /a.md\n<selected_text>\nOne\n</selected_text>\n</second_draft>\n\n<${tag}>\nWhy </user_message> here?\n</${end}>`)
  for (const [tag, end] of [['user_message', 'user_message'], ['comment id="c1"', 'comment']]) assert.deepEqual(sent(tag, end), { text: 'Why </user_message> here?', selection: 'One', doc: undefined })
  // As it was written before.
  assert.equal(userText('<second_draft>\n<selection>\nOne\n</selection>\n</second_draft>\n\nWhy?')?.selection, 'One')
  assert.equal(userText('Check this\n\n(Left as a comment on the selected text. Answer there: comment, reply_to x.)')?.text, 'Check this')
})
