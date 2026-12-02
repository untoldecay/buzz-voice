# Voice: a Buzz 1.0 plugin that reads messages aloud

Hover a message and click the speaker icon (also in the message menu as **Read aloud**). The message is read with the voices already on your Mac, so nothing is downloaded and nothing leaves the computer. While it reads, **■ Stop** sits beside the message's time. Playing another message stops the first.

- The language (French or English) is guessed per message, and each has its own voice.
- Code blocks are read as "code", links by their text, bare URLs as "link".
- **Settings → Voice** picks the voices and the speed, with a Test button.
- Better voices: macOS **System Settings → Accessibility → Spoken Content → System voice → Manage Voices**, then download a Premium or Enhanced voice. The plugin prefers those.

## Install

In Buzz 1.0: **Settings → Plugins → Manage plugins → Add**, then either **Browse** and pick the `plugin` folder, or **Add from Git** with this repository and the path `plugin`.

## Develop

Plain JS, no build step (`plugin/plugin.js`, `plugin/manifest.json`). Tests: `node --test plugin.test.mjs`.

Later: a Kokoro voice (local model) as an option.
