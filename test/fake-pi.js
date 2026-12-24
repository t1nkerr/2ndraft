// Stands in for Pi in the tests: speaks as `pi --mode rpc` does.
import { randomUUID } from 'node:crypto'
import readline from 'node:readline'

if (process.argv.includes('--list-models')) {
  console.log('provider  model  context  max-out  thinking  images\ntest  one  200K  64K  no  no')
  process.exit()
}

const say = (o) => console.log(JSON.stringify(o))
const sessionId = randomUUID()
const text = (s) => {
  say({ type: 'message_update', assistantMessageEvent: { type: 'text_start' } })
  say({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: s } })
  say({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })
}
let busy = false
let asks = null
const settle = () => {
  busy = false
  say({ type: 'agent_settled' })
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, type, message, streamingBehavior, cancelled } = JSON.parse(line)
  const reply = (more) => say({ id, type: 'response', command: type, success: true, ...more })
  if (type === 'get_state') reply({ data: { sessionId } })
  else if (type === 'extension_ui_response' && id === asks && cancelled) {
    text('Listening.')
    asks = null
  } else if (type === 'abort') {
    reply()
    if (busy) settle()
  } else if (type === 'prompt') {
    const asked = message.split('<user_message>\n').pop().split('\n</user_message>')[0]
    if (busy && streamingBehavior !== 'steer') return reply({ success: false, error: 'Agent is already processing' })
    // Its answer and what it says next arrive together.
    process.stdout.cork()
    setImmediate(() => process.stdout.uncork())
    reply({ data: { disposition: busy ? 'queued' : 'started' } })
    if (busy) {
      text(`Steered: ${asked}`)
      // One that comes as it finishes begins another run.
      return settle()
    }
    busy = true
    say({ type: 'agent_start' })
    // An extension of the user's wants an answer first.
    if (asked === 'LISTEN') return say({ type: 'extension_ui_request', id: (asks = randomUUID()), method: 'confirm', title: 'Sure?' })
    text(`Heard: ${asked}`)
    settle()
  }
}).on('close', () => process.exit())
