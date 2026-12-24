// Stands in for Antigravity in the tests: speaks the Agent Client Protocol. A prompt that comes while it works on
// another takes over from it, as in the real one.
import { randomUUID } from 'node:crypto'
import readline from 'node:readline'

const say = (o) => console.log(JSON.stringify({ jsonrpc: '2.0', ...o }))
const sessionId = randomUUID()
const tell = (text) => say({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
let working = null
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const reply = (result) => say({ id, result })
  if (method === 'initialize') reply({ agentCapabilities: { promptCapabilities: { image: true } } })
  else if (method === 'session/new') reply({ sessionId })
  else if (method === 'session/prompt') {
    const asked = params.prompt.at(-1).text.split('<user_message>\n').pop().split('\n</user_message>')[0]
    const over = working
    if (over !== null) say({ id: over, result: { stopReason: 'end_turn' } })
    working = id
    if (asked === 'LISTEN') return tell('Listening.')
    // In pieces, and not at once.
    tell(over === null ? 'Heard: ' : 'Steered: ')
    setTimeout(() => {
      tell(asked)
      working = null
      reply({ stopReason: 'end_turn' })
    }, 100)
  } else if (method !== 'session/cancel') say({ id, error: { code: -32601, message: 'No such method' } })
}).on('close', () => process.exit())
