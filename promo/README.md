# The promo video

`2ndraft.mp4`: 58 seconds, 1920×1080, 60 fps. Needs Chrome, ffmpeg, and GarageBand's Apple Loops (Disco Funk, Vintage Breaks). From the project folder, after `npm run build`:

    npx tsx promo/film.ts      # drives the real app and photographs each state; with --still, only promo/screenshot.png
    node promo/sound.js        # makes the music and sounds
    npx tsx promo/render.ts    # draws every frame and writes the video

- Captions, camera and scenes: `film.html`
- Timing, for picture and sound both: `cues.cjs`
- What the agent says and changes (scripted, so each take is the same): `agent.js`

The music is arranged from Apple Loops, which may be used in your own soundtracks but not passed on as loops or as a music bed. So the loops and the separate soundtrack stay out of the repository (`.build` is ignored).
