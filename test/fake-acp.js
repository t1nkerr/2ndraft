// Stands in for Antigravity and Kimi in the tests: speaks the Agent Client Protocol. A prompt that comes while it
// works on another takes over from it, or is refused when it is Kimi, as in the real ones.
import { randomUUID } from 'node:crypto'
import readline from 'node:readline'

const say = (o) => console.log(JSON.stringify({ jsonrpc: '2.0', ...o }))
const sessionId = randomUUID()
const tell = (text) => say({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
const kimi = /kimi/.test(process.argv[1])
let working = null
let steps = 0
let inStep = false
let stopped = false
/** Works in steps until it is stopped, and says so when that was in the middle of one. */
function step(ms) {
  if (working === null) return
  const toolCallId = `s${++steps}`
  inStep = true
  say({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId, title: 'Step', status: 'pending' } } })
  setTimeout(() => {
    if (working === null) return
    inStep = false
    say({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' } } })
    setTimeout(step, 150, ms)
  }, ms)
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const reply = (result) => say({ id, result })
  if (method === 'initialize') reply({ agentCapabilities: { promptCapabilities: { image: true } } })
  else if (method === 'session/new') reply({ sessionId })
  else if (method === 'session/prompt') {
    const asked = params.prompt.at(-1).text.split('<user_message>\n').pop().split('\n</user_message>')[0]
    if (kimi && working !== null) return say({ id, error: { code: -32600, message: 'another turn is already in progress' } })
    const over = working
    if (over !== null) say({ id: over, result: { stopReason: 'end_turn' } })
    working = id
    if (asked === 'LISTEN' || asked === 'LISTEN LONG') {
      tell('Listening.')
      if (kimi) step(asked === 'LISTEN' ? 400 : 60000)
      return
    }
    // In pieces, and not at once.
    tell(over === null && !stopped ? 'Heard: ' : 'Steered: ')
    setTimeout(() => {
      tell(asked)
      working = null
      reply({ stopReason: 'end_turn' })
    }, 100)
  } else if (method === 'session/cancel') {
    if (working === null) return
    if (inStep) tell('Cut off.')
    stopped = true
    say({ id: working, result: { stopReason: 'cancelled' } })
    working = null
  } else say({ id, error: { code: -32601, message: 'No such method' } })
}).on('close', () => process.exit())
