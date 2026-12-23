# 2ndraft

If you hate Word and Google Docs, and you are tired of writing prose inside a code editor just to use AI agents, this is for you.

2ndraft is a local writing app for plain Markdown files. Your CLI agents sit beside the page and edit your drafts with tracked changes and comments, so you can accept or reject every change yourself. Everything stays on your machine: a small Node server reads your folder and runs the agents you already have signed in.

![A document with suggested changes, beside a chat with an agent](promo/screenshot.png)

[Watch the video](promo/2ndraft.mp4) (1 minute)

## Requirements

- Windows, macOS, or Linux with Node.js 22.22+
- At least one CLI agent installed and signed in: Claude Code (`claude`), Codex (`codex`), Pi (`pi`), Kimi Code (`kimi`), or Antigravity (`agy`). Desktop apps are not supported.
- Optional: `pandoc` for `.docx` export

## Run

    npm install
    npm run app      # builds and serves http://localhost:4747

Use `npm start` to skip the build.

Optional environment variables:
- `PORT`: server port (default `4747`)
- `SECOND_DRAFT_DATA`: where 2ndraft stores state, pending changes, and comments (default `.data`)
- `SECOND_DRAFT_<AGENT>_PATH`: path to an agent binary if it is not on your `PATH`

## Good to know

- Select text and ask an agent about it. **+** adds a quick prompt of your own, with a shortcut if you like.
- ⚡ in the chat box, or `/`, has your chat prompts. Change any prompt in Settings.
- Press `⌘/` (`Ctrl+/` on Windows and Linux) for the keyboard shortcuts. Click one to change it.
- Your `.md` files stay plain Markdown on disk (with pending changes applied). The pending redlines and comments themselves live in `.data`.
- Agents run in the open folder with your own permissions and no permission prompts. Claude Code, Codex, and Pi follow their own settings; for Kimi Code and Antigravity, 2ndraft approves every step.
- The server only accepts requests from its own page on your machine.

## Code

- `src/`: editor UI (React, Tiptap)
- `server/`: file handling, chats, and the four document tools exposed to agents (`doctools.ts`)
- `server/harness/`: one adapter per agent
- `server/platform.ts`: OS-specific code (Windows, macOS, Linux)
- `shared/`: types shared between client and server
- `promo/`: the video, and what makes it

Run `npm run dev` to rebuild on change, `npm run typecheck` to check types, and `npm test` after a build (needs Chrome).

MIT license. `src/vendor/suggest-changes` is by Handle with Care Collective, under its own MIT license.
