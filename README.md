# Remashed

A mashup editor for your Reboxed collection: the voice of one track on the music of another, from the stems Reboxed made on your computer.

- **Propose**: one click builds a whole mashup (voice on the breaks and grooves, out before each drop, blocks of 32 beats, a few actions). « Another idea » arranges it another way. No account, no AI key needed.
- **Editor**: clips with their real waveform, dragged, trimmed, split and copied on the beat; actions placed where you want them (mute, volume, fade, bass out, filter, echo, reverb, roll, vinyl stop, reverse, silence); undo, redo, recovery after a crash.
- **In your own words** (optional): Gemini with your key, or your own AI agent through MCP, with the same operations as the editor.
- **Export MP3**: 320, 256 or 192 kbps, decoded again and measured before it is given. It goes to `<Reboxed database>/remashed/mashups/`, where Reboxed finds it with its beat grid, key and cue points.
- **Projects** are `.rmshd` files, in `<Reboxed database>/remashed/projects/` or where you save them.
- Reads your Reboxed collection, never changes it. Looks like Reboxed: same themes, same choices.

Windows only.

```
npm install
npm start          # the app
npm test           # unit tests
npm run smoke      # end-to-end check on a fake collection
npm run dist       # installer in dist/
```

Copyright (c) 2026 Matéo Leclerc EI. All rights reserved (see LICENSE).
