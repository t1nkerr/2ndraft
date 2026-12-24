// Stands in for Codex in the tests: speaks as `codex app-server` and `codex exec --json` do, and uses 2ndraft's
// document tools over MCP. In a folder with a file named .old-codex it knows only the second.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import readline from 'node:readline'

const say = (o) => console.log(JSON.stringify(o))
/** The user's own words in a message. */
const words = (prompt) => prompt.split('</second_draft>').pop().replace(/^\s*<(user_message|comment)[^>]*>\n|\n<\/(user_message|comment)>\s*$/g, '')
const use = async (name, args) => {
  const url = JSON.parse(process.argv.find((a) => a.startsWith('mcp_servers.doc.url=')).split('url=')[1])
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  return res.text()
}

/** Something the agent started, which must not outlive a stop. */
let child
/** Does what it is asked; `steered` is the next message that comes while it works. */
async function answer(prompt, args, tell, steered) {
  const asked = words(prompt)
  if (asked.startsWith('WAIT ')) {
    child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    fs.writeFileSync(asked.slice(5), JSON.stringify([process.pid, child.pid]))
    await new Promise((r) => setTimeout(r, 60000))
  }
  // Works until it is told something else.
  if (asked === 'LISTEN') {
    tell('Listening.')
    return tell(`Steered: ${await steered}`)
  }
  // What it is given to read goes into a file, for a test to look at.
  if (asked.startsWith('READ ')) {
    const body = await use('read_document', {})
    fs.writeFileSync(asked.slice(5), JSON.parse(body.slice(body.indexOf('{'))).result.content.map((c) => c.text).join('\n'))
  }
  const call = /^(EDIT|TABLE) /.exec(asked)
  if (call) {
    const body = await use(call[1] === 'EDIT' ? 'edit_document' : 'edit_table', JSON.parse(asked.slice(call[0].length)))
    tell(body.includes('Done') ? 'Edited.' : body)
  } else tell(asked === 'SHOW' ? JSON.stringify({ args, prompt }) : `Heard: ${asked}`)
}

if (process.argv[2] === 'app-server') {
  if (fs.existsSync('.old-codex')) process.exit(2)
  let threadId, how, steer
  let turn = 0
  let busy = false
  const note = (method, params) => say({ method, params: { threadId, ...params } })
  const end = (status) => {
    busy = false
    note('turn/completed', { turn: { id: `t${turn}`, status, error: null } })
  }
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line)
    const reply = (result) => say({ id, result })
    if (method === 'initialize') reply({})
    else if (method === 'thread/start' || method === 'thread/resume') {
      threadId = params.threadId ?? randomUUID()
      how = params
      reply({ thread: { id: threadId } })
    } else if (method === 'turn/start') {
      busy = true
      reply({ turn: { id: `t${++turn}` } })
      let items = 0
      const tell = (text) => note('item/completed', { item: { id: `i${++items}`, type: 'agentMessage', text } })
      const args = [...process.argv.slice(2), JSON.stringify(how), JSON.stringify({ ...params, input: undefined })]
      answer(params.input.at(-1).text, args, tell, new Promise((r) => (steer = r))).then(() => end('completed'))
    } else if (method === 'turn/steer') {
      if (!busy || params.expectedTurnId !== `t${turn}`) return say({ id, error: { code: -32600, message: 'no active turn to steer' } })
      // Its answer and what it says next arrive together.
      process.stdout.cork()
      setImmediate(() => process.stdout.uncork())
      reply({ turnId: `t${turn}` })
      steer(words(params.input.at(-1).text))
    } else if (method === 'turn/interrupt') {
      child?.kill()
      reply({})
      end('interrupted')
    }
  }).on('close', () => process.exit())
} else {
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  // A chat that goes on keeps its id.
  const id = process.argv.includes('resume') && process.argv.find((a) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(a))
  say({ type: 'thread.started', thread_id: id || randomUUID() })
  process.on('SIGINT', () => {
    child?.kill()
    process.exit(130)
  })
  await answer(prompt, process.argv.slice(2), (text) => say({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text } }), new Promise((r) => setTimeout(r, 1500, 'nobody')))
  say({ type: 'turn.completed' })
}
