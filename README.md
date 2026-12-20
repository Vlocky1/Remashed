# Remashed

A DJ that plays your Reboxed collection for you, and a workshop for mashups and transitions, from the stems Reboxed made on your computer.

- **DJ**: say what you want ("du rawstyle qui monte", "tranquille", "plein de mashups") or tap a vibe. It picks the tracks (key, tempo, sound, genre, energy, artists that go together), mixes them on the beat (bass swap, filter, cut, and a mashup when a voice fits: the vocals of one track over the instrumental of the other, shifted into its key), and talks between tracks with a Windows voice. Passer, change of vibe, and the set kept for Reboxed.
- Artists that go together come from Deezer's public API (free, no account, artist names only; can be turned off).
- **Atelier**: the set made by hand, the mashup lab, transitions you can hear beat-matched and in key, AI with Gemini (your key) or your own agent through MCP.
- Reads your Reboxed collection (read only). Saved sets go to `<Reboxed database>/remashed/`; Reboxed (extension REMASHED) brings each one in as a playlist whose transitions the Automix plays live.

Windows only.

```
npm install
npm start          # the app
npm test           # unit tests
npm run smoke      # end-to-end check on a fake collection
npm run dist       # installer in dist/
```

Copyright (c) 2026 Matéo Leclerc EI. All rights reserved (see LICENSE).
