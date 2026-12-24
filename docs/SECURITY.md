# What is protected and what is not

Songs, their titles, group names, names inside groups and notes about shared links are sealed on the person's device (AES-256-GCM, keys derived with HKDF, all from the browser's Web Crypto). The server and its backups store only sealed blocks padded to 1 KB. The key is in the personal link, after `#`, which browsers do not send to servers.

## Protected from

- **A stolen database or backup, a curious administrator reading files.** Without a personal link nothing opens. Keys are 256 random bits, so guessing is hopeless.
- **Other members and the owner in the app.** The owner sees the name written on the invitation or typed by the person at the choir link, the date and the last day of use. Every database query is bound to the signed-in person, and even a mix-up would give a block the wrong key cannot open.
- **Visitors without a library.** They get the page and the entry screen; no song, list or name. Every response asks search engines not to index the site.
- **Another person's assistant.** An assistant's token opens one person's library only.
- **Logs.** They hold a route template, a status and a time. No addresses, titles, keys or ids.
- **Moved or replaced blocks.** Each one is tied to its place and does not open elsewhere.

## Not protected from

- **Whoever controls the server and changes the page.** A replaced page could send the key away. This holds for any encrypted web page. The promise is "nobody can read it by looking", not "nobody could ever build a trap".
- **The moment an assistant works.** For a request the server opens the song in memory and forgets it. The assistant's own service (Anthropic, OpenAI) sees the songs it reads and writes under its own rules.
- **A leaked personal link.** Whoever has it has the songs. "Сменить ключ" re-seals everything and cuts off the old link, other devices and assistants.
- **A leaked choir link.** Whoever has it can enter as a new person with an empty library and the common song, and sees nobody. Replacing or switching the link off closes the way; withdraw the strangers one by one. A person whose access was withdrawn can come back by a link that still works. The database keeps a hash of the link and a copy sealed with the owner's key.
- **A lost personal link.** With no signed-in device left the songs cannot be recovered by anyone. Safari may erase a site's data after a week without visits, so the first screen asks to save the link.
- **Copies.** Revoking a link or removing a member stops new access; copies already taken stay. A removed member keeps the old group key, but the server gives them nothing more.
- **Metadata.** The server knows how many songs a person has, their approximate size, when they changed, who is in a group with whom and which assistants are connected.

## Limits

Per address: 1500 requests a minute (a choir may share one Wi-Fi), 120 with a wrong key, 60 invitation attempts. Per person: 300 a minute, 300 songs, 1 MB. Personal invitations work once and for 14 days. A choir link lets 200 people in, from one address 80 at once and then 2 a minute; a new link starts the count again. The library is sent whole, so 1 MB per person also keeps memory bounded: 30 full libraries read at the same moment peaked at about 140 MB; the service is capped at 256 MB.
