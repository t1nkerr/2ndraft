// Rebuilds the app and restarts the server as files change. In one script, since `a & b` means something else on Windows.
import { spawn } from 'node:child_process'

const run = (...args) => spawn(process.execPath, args, { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0))
run('node_modules/vite/bin/vite.js', 'build', '--watch')
run('node_modules/tsx/dist/cli.mjs', 'watch', 'server/index.ts')
