// Stands in for Codex in the tests: prints the same JSON lines, and uses 2ndraft's document tools over MCP.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'

const say = (o) => console.log(JSON.stringify(o))
let prompt = ''
for await (const chunk of process.stdin) prompt += chunk
// A chat that goes on keeps its id.
const id = process.argv.includes('resume') && process.argv.find((a) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(a))
say({ type: 'thread.started', thread_id: id || randomUUID() })

const asked = prompt.split('</second_draft>').pop().trim()
if (asked.startsWith('WAIT ')) {
  // Something the agent started, which must not outlive a stop.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  fs.writeFileSync(asked.slice(5), JSON.stringify([process.pid, child.pid]))
  process.on('SIGINT', () => {
    child.kill()
    process.exit(130)
  })
  await new Promise((r) => setTimeout(r, 60000))
}
const call = /^(EDIT|TABLE) /.exec(asked)
if (call) {
  const url = JSON.parse(process.argv.find((a) => a.startsWith('mcp_servers.doc.url=')).split('url=')[1])
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: call[1] === 'EDIT' ? 'edit_document' : 'edit_table', arguments: JSON.parse(asked.slice(call[0].length)) } }),
  })
  const body = await res.text()
  say({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: body.includes('Done') ? 'Edited.' : body } })
} else say({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: asked === 'SHOW' ? JSON.stringify({ args: process.argv.slice(2), prompt }) : `Heard: ${asked}` } })
say({ type: 'turn.completed' })
