# Hold the note

A vocal trainer for a choir: pick a phrase, sing it, see how many cents you are off. Everyone has a private, encrypted song library; people enter by one invitation link for the whole choir and add songs by asking their own AI assistant over MCP.

One Node.js process, one SQLite file, no runtime dependencies.

```
npm install
npm run dev                                   # http://localhost:8793, data in ./data
node dist/server.mjs invite-owner "Owner"     # a one-time link for the first person
npm test
PLAYWRIGHT_BROWSERS_PATH=node_modules/.browsers npm run e2e            # both engines: the whole path, the sound, every screen size
```

## How it works

- **Entering.** Without a library of their own a visitor sees only the entry screen. The owner makes one link for the whole choir (`/#c=...`, can be replaced or switched off) or a one-time personal invitation (`/#i=...`). Entering creates a random personal key on the phone. The personal link `/#k=...` is that key: it signs in on another device and brings the songs back after a lost phone. There is no email, password or reset.
- **The common song** comes from the server (`/api/common`) to those who have entered.
- **Songs** are plain text (`src/shared/song.ts`), the same on the page, in MCP and in storage: a line of words with syllables split by hyphens, then a line with as many notes. `C4:2` is a note of two beats; the optional line `Темп: 104` above the first phrase is the number of quarter notes a minute, 96 without it.
- **Sharing.** A link opens one song and can be revoked; a group is a shelf several people see.
- **Assistants** use `/mcp` (Streamable HTTP) and sign in with OAuth on the trainer's own page, or with a key made in "Мой агент".

Notes last as long as the song says, by its tempo and their beats; "Длительность нот" in the settings stretches all of them, from 50 % (twice as fast) to 300 % (three times slower).

A syllable counts once its note has been held in the corridor for 0.8 of the length the sample gives it, but at least 0.1 s. The same note repeated needs no silence between the syllables: one breath passes them one after another, each for its own full time. Pieces broken by a silence are not added up. While "▶ Фраза" or "▶ Песня" leads, the next syllable waits for its note in the sample, and a note begun in time may still be finished after the sample has gone on to the next one: a voice is always a little behind.

"▶ Песня" plays all the phrases one after another, and the screen follows. A song with a tempo goes on in strict time, the breath being a part of the last note; one without it gets a pause of one beat but at least half a second between the phrases. Pressed again, the button stops the song. A page out of sight stops any sample.

While a sample sounds, the page compares the microphone with what it plays (`src/client/leak.ts`): a sample leaking from the headphones is not taken for a voice, while a voice singing the same note over it is, even when it is no louder than the leak. While it is not yet clear which of the two is heard, the time is kept and counts once it turns out to be a voice. After a silence that takes up to 0.2 s, so in a fast song the first syllable of a phrase may be missed. During recording the sample is played softer, so that less of it leaks.

The sample can be a tone, a piano or a choir; the recordings are CC BY, see [web/sounds/LICENSE.txt](web/sounds/LICENSE.txt).

What is protected and what is not: [docs/SECURITY.md](docs/SECURITY.md).

## Settings

| Variable | Default | |
|---|---|---|
| `HTN_ORIGIN` | `http://localhost:8793` | public address, no trailing slash |
| `HTN_PORT`, `HTN_HOST` | `8793`, `127.0.0.1` | where to listen |
| `HTN_DB` | `data/hold-the-note.db` | database file |
| `HTN_ASSISTANT_HOSTS` | `claude.ai,claude.com,chatgpt.com` | who may receive sign-in codes, besides programs on the person's own computer |

## Deployment

For Debian with nginx, systemd and certbot. Copy `deploy/config.example.sh` to `deploy/config.sh`; the domain is set only there.

```
deploy/install.sh check | install | rollback | remove
deploy/install.sh invite-owner
```

`install` can be repeated to update. It saves the nginx configuration first, touches only its own files, and puts everything back if a step fails. Restoring a copy: stop the service, replace `/var/lib/hold-the-note/hold-the-note.db` with a file from `backups/`, delete the `-wal` and `-shm` files next to it, start the service.

`scripts/import-from-page.ts` moves private songs from the original single-page version into a personal library.
