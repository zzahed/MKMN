# MKMN AI 0.0.3-rc.4

This Windows 11 ARM64 candidate is for the controlled HUMAIN pilot and includes the changes in RC3. The [GitHub prerelease](https://github.com/zzahed/MKMN/releases/tag/v0.0.3-rc.4) will carry the installer and verification files after device acceptance. The latest stable release is v0.0.2.

## Changes since RC3

- Presentations reach their first slide sooner. The steps that ask how many slides to make and that choose colours, fonts and a background no longer think before they answer. The look the model chooses is now kept when it answers in a looser form than the app asked for, instead of being dropped after a second try. [Faster presentations](https://github.com/zzahed/MKMN/pull/83)
- A Word, Excel or PowerPoint file in a build plan goes back to the chat, which makes it in the app's own form, instead of leaving an empty canvas. A request such as "one slide presentation for the upstream business" is now recognised as a presentation. [Office files and presentations](https://github.com/zzahed/MKMN/pull/81)
- Stories and poems are answered in the chat instead of being built into a page. File actions are explained more clearly, and the chat offers to build something less often when it is not wanted. [Chat answers and build offers](https://github.com/zzahed/MKMN/pull/80)
- The Start menu, desktop shortcuts and the Apps list show the MKMN icon again: the installer now puts icon.ico next to MKMN.exe, where they look for it. [Installer icon](https://github.com/zzahed/MKMN/pull/82)

## Installation and verification

Use a Windows 11 ARM64 Snapdragon PC. Local NPU inference requires Qualcomm GenieX 0.11.0 or newer, a Windows NPU driver and a compatible model. The installer bundles Node.js 26.13.1. Piper read-aloud requires a separate phonemizer. The bundled Sherpa-ONNX runtime supports Kokoro. [RC3 changes](RELEASE_NOTES_v0.0.3-rc.3.md)

Verify the installer against its SHA-256 manifest and build provenance. The release operator records physical Snapdragon X2 install, upgrade, non-administrator launch, NPU model switching and relaunch results for that same installer. Stable promotion requires documented hardware acceptance and independent security sign-off. [Verification instructions](../TRUST.md) · [Hardware acceptance](https://github.com/zzahed/MKMN/issues/47) · [Security review](https://github.com/zzahed/MKMN/issues/49)
