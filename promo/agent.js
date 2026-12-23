// Stands in for Claude Code while filming: same JSON lines as the real CLI, with scripted answers,
// but its edits and replies go through 2ndraft's real document tools.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import readline from 'node:readline'
const say = (o) => console.log(JSON.stringify(o))
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const arg = (name) => process.argv.find((a) => a.startsWith(name + '='))?.split('=')[1] ?? process.argv[process.argv.indexOf(name) + 1]
const session_id = process.argv.some((a) => a.startsWith('--session-id')) ? arg('--session-id') : process.argv.some((a) => a.startsWith('--resume')) ? arg('--resume') : randomUUID()
const model = 'claude-opus-5-6'
const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
const models = [
  { value: 'default', resolvedModel: model, displayName: 'Default', description: '', supportedEffortLevels: efforts },
  { value: 'opus', resolvedModel: model, displayName: 'Opus 5.6', description: '', supportsEffort: true, supportedEffortLevels: efforts },
]

// 2ndraft's document tools are reached over the same pipe.
const asked = new Map()
let n = 0
const mcp = (method, params) => new Promise((done) => {
  const request_id = 'r' + ++n
  asked.set(request_id, done)
  say({ type: 'control_request', request_id, request: { subtype: 'mcp_message', server_name: 'doc', message: { jsonrpc: '2.0', id: n, method, params } } })
})
const assistant = (block) => say({ type: 'assistant', uuid: randomUUID(), session_id, parent_tool_use_id: null, message: { id: 'm' + ++n, role: 'assistant', model, content: [block] } })
const msg = (text) => assistant({ type: 'text', text })
// Each step is announced and finished as Claude does it, slowly enough to be photographed.
const use = async (tool, input) => {
  const id = 't' + ++n, own = tool === 'WebSearch'
  assistant({ type: 'tool_use', id, name: own ? tool : 'mcp__doc__' + tool, input })
  await wait(1300)
  const res = own ? { content: [] } : (await mcp('tools/call', { name: tool, arguments: input })).result
  const text = (res?.content ?? []).map((c) => c.text ?? '').join('')
  say({ type: 'user', uuid: randomUUID(), session_id, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text, is_error: !!res?.isError }] } })
  return text
}

async function answer(prompt) {
  if (process.env.PROMO_LOG) fs.appendFileSync(process.env.PROMO_LOG, prompt + '\n=====\n')
  say({ type: 'system', subtype: 'init', session_id, uuid: randomUUID(), model, tools: [], mcp_servers: [{ name: 'doc', status: 'connected' }] })
  await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude', version: '1' } })
  const PACE = process.env.PROMO_STILL ? 0 : 1500
  await wait(PACE)
  if (/another pass/i.test(prompt.split('</second_draft>').pop())) {
    const doc = await use('read_document', {})
    await use('WebSearch', { query: 'do homing pigeons follow roads GPS study' })
    for (const [old_string, new_string] of [
      ['very good cliff', 'cliff with better food'],
      ['follows roads.', 'follows roads, right down to the exits.'],
    ]) {
      await use('edit_document', { edits: [{ old_string, new_string }] })
      await wait(PACE)
    }
    await use('comment', { reply_to: /<comment id="([\w-]+)"/.exec(doc)?.[1], text: 'It holds up. A 2004 GPS study caught them taking motorway exits.' })
    await wait(PACE)
    msg('Kept your edit, added mine, and checked the road claim. It holds up.')
  } else {
    await use('edit_document', { edits: [{ old_string: "Pigeons aren't just birds, they're a testament to nature's rich tapestry.", new_string: 'They all look grey until you stop for one.' }] })
    await wait(PACE)
    msg('Rewrote it in plain words.')
  }
  say({ type: 'result', subtype: 'success', is_error: false, result: '', session_id, uuid: randomUUID() })
}

for await (const line of readline.createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const m = JSON.parse(line)
  if (m.type === 'control_request') say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: m.request.subtype === 'initialize' ? { commands: [], agents: [], models, account: {}, output_style: 'default', available_output_styles: ['default'] } : {} } })
  else if (m.type === 'control_response') { asked.get(m.response.request_id)?.(m.response.response?.mcp_response ?? {}); asked.delete(m.response.request_id) }
  else if (m.type === 'user') void answer([].concat(m.message.content).map((c) => c.text ?? c).join('\n'))
}
