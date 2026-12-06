# MKMN AI 0.0.3-rc.5

This Windows 11 ARM64 candidate is for the controlled HUMAIN pilot and includes the changes in RC4. The [GitHub prerelease](https://github.com/zzahed/MKMN/releases/tag/v0.0.3-rc.5) will carry the installer and verification files after device acceptance. The latest stable release is v0.0.2.

## Changes since RC4

- Questions about a project's files find the right pages more often on the larger NPU models. Before choosing pages, the app asks the model which parts of the files hold the answer. A model that answered with its thinking, counted up the list, or named parts that do not exist had its numbers taken as real choices. Its reply is now set aside and the app's own word search decides instead. [Better answers from project files](https://github.com/zzahed/MKMN/pull/87)
- When two pages match a question almost equally and only one of them fits whole, the whole one is read first. A page of accounting rules no longer pushes out the results page, so a question such as "Did Aramco make a profit in Q3 2026?" on Qwen3-8B gets the figures. [Better answers from project files](https://github.com/zzahed/MKMN/pull/87)
- A short internal question to the model, such as which pages to read, is no longer continued when it reaches its length limit. It was being continued with a request to finish a file, which added stray text to the reply. [Better answers from project files](https://github.com/zzahed/MKMN/pull/87)
- When a model spends all the room left for its answer on thinking, it is asked once more without thinking, so the person gets an answer instead of an empty reply. [Better answers from project files](https://github.com/zzahed/MKMN/pull/87)
- The run records now count the words read by every request of an answer that was continued, not only the last request. [Better answers from project files](https://github.com/zzahed/MKMN/pull/87)
- A request for one or two slides makes one or two slides. "One slide presentation…", "a single slide" or "two slides" was read as no count and made 7 slides. One slide is now a single content slide, and two are a cover and one content slide. [Presentations](https://github.com/zzahed/MKMN/pull/89)
- Slides are written without thinking first. On Qwen3-8B, two slides of an RC4 deck spent their whole answer on thinking and came out empty, and others took 40 seconds for a few lines. The deck's summary is written the same way. [Presentations](https://github.com/zzahed/MKMN/pull/89)
- When the model server returns an empty answer just after a long one, the app waits a moment and asks again, instead of leaving the slide with only its title. [Presentations](https://github.com/zzahed/MKMN/pull/89)
- More of the look the model chooses is kept: colours it names in its own words, such as a background and a main colour, are now used. [Presentations](https://github.com/zzahed/MKMN/pull/89)
- Two libraries are updated for security advisories: cross-spawn to 7.1.2, used by a development tool, and DOMPurify to 3.5.1, used to draw diagrams in the window. [Dependency updates](https://github.com/zzahed/MKMN/pull/88)

## Installation and verification

Use a Windows 11 ARM64 Snapdragon PC. Local NPU inference requires Qualcomm GenieX 0.11.0 or newer, a Windows NPU driver and a compatible model. The installer bundles Node.js 26.13.1. Piper read-aloud requires a separate phonemizer. The bundled Sherpa-ONNX runtime supports Kokoro. [RC4 changes](RELEASE_NOTES_v0.0.3-rc.4.md)

Verify the installer against its SHA-256 manifest and build provenance. The release operator records physical Snapdragon X2 install, upgrade, non-administrator launch, NPU model switching and relaunch results for that same installer. Stable promotion requires documented hardware acceptance and independent security sign-off. [Verification instructions](../TRUST.md) · [Hardware acceptance](https://github.com/zzahed/MKMN/issues/47) · [Security review](https://github.com/zzahed/MKMN/issues/49)
