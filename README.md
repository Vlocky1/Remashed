# Remashed

Mashups and transitions prepared with AI, from the stems Reboxed made on your computer, played live in Reboxed.

- Reads your Reboxed collection (read only): playlists, BPM, keys, phrases, and where the vocals are in each track's stems.
- Mashup lab: for a track, the vocals of other tracks that fit over its instrumental (key shift, tempo change, how much they sing), with a preview.
- Set editor: order, and for each transition its style (fade, bass swap, filter, cut, mashup), length, exit and entry on bars, and a warning when two vocals would be heard at once.
- AI: Gemini with your own key, or your own agent through MCP (`claude mcp add remashed …`, the command is in the AI dialog).
- Saved sets go to `<Reboxed database>/remashed/`; Reboxed (extension REMASHED, 1.53.0 and later) brings each one in as a playlist whose transitions the Automix plays live.

Experimental first draft. Windows only.

```
npm install
npm start          # the app
npm test           # unit tests
npm run smoke      # end-to-end check on a fake collection
npm run dist       # installer in dist/
```

Copyright (c) 2026 Matéo Leclerc EI. All rights reserved (see LICENSE).
