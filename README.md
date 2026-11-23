[![outlook-ew](https://snapcraft.io/outlook-ew/badge.svg)](https://snapcraft.io/outlook-ew)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=0xfcmartins_ms-wrappers&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=0xfcmartins_ms-wrappers)
[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=0xfcmartins_ms-wrappers&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=0xfcmartins_ms-wrappers)
[![Bugs](https://sonarcloud.io/api/project_badges/measure?project=0xfcmartins_ms-wrappers&metric=bugs)](https://sonarcloud.io/summary/new_code?id=0xfcmartins_ms-wrappers)
[![Vulnerabilities](https://sonarcloud.io/api/project_badges/measure?project=0xfcmartins_ms-wrappers&metric=vulnerabilities)](https://sonarcloud.io/summary/new_code?id=0xfcmartins_ms-wrappers)
[![Technical Debt](https://sonarcloud.io/api/project_badges/measure?project=0xfcmartins_ms-wrappers&metric=sqale_index)](https://sonarcloud.io/summary/new_code?id=0xfcmartins_ms-wrappers)

# Web Wrappers
**Unofficial Electron wrappers for web applications, built for Linux desktop.**

[![SonarQube Cloud](https://sonarcloud.io/images/project_badges/sonarcloud-dark.svg)](https://sonarcloud.io/summary/new_code?id=0xfcmartins_ms-wrappers)

## Description
This project provides Electron-based desktop applications that wrap web services, making them feel more like native applications. Currently, it includes wrappers for:
- Microsoft Teams
- Outlook

Each wrapper has its own configuration and can be built and run independently.
## Features
- Clean desktop integration with application icons
- Window state persistence (position and size)
- Snap package generation for easy installation on Linux systems
- Development mode for quick testing

## Requirements
- Node.js and npm
- Electron
- Snapcraft (for building snap packages)

## Installation
Clone the repository and install dependencies:
``` bash
    git clone https://github.com/0xfcmartins/teams-ew.git
    cd teams-ew
    npm install
```
## Available Scripts
### Development Mode
Run applications in development mode for testing:
``` bash
    # Run Teams
    npm run dev:teams
    
    # Run Outlook
    npm run dev:outlook
```
### Building Applications
Build the applications for distribution:
``` bash
    # Build Teams
    npm run build:teams
    
    # Build Outlook
    npm run build:outlook
```
The build process will create:
- Debian package (.deb)
- AppImage
- Snap package

### Installing the Snap Package
To install the generated snap package locally, you must use the `--dangerous` flag because the package is not signed by the Snap Store:
``` bash
    sudo snap install ./build/teams/teams-ew_1.0.5_amd64.snap --dangerous
```

### Running Built Applications
Run the applications directly using Electron:
``` bash
    # Run Teams
    npm run run:teams
    
    # Run Outlook
    npm run run:outlook
```
## Security keys (FIDO2)
Electron has no WebAuthn transport on Linux, so Microsoft sign-in pages that ask for a
security key would hang. On `login.microsoftonline.com`, `login.microsoft.com` and
`login.live.com`, the wrapper performs the sign-in itself through Yubico's `fido2-tools`
(`fido2-token` / `fido2-assert`), behind a PIN / touch dialog:

- **Requirements:** `fido2-tools` on the host for `.deb` / dev runs (`sudo apt install fido2-tools`);
  the snap stages it and uses the `u2f-devices` interface.
- **Scope:** sign-in (assertion) only. Registering a new key must be done in a regular browser.
- **Fallback:** without `fido2-tools`, or on any other page, WebAuthn is hidden from the page so
  the server offers another method (Authenticator, SMS, ...).
- **Tests:** `npm test` (uses fake `fido2-tools` from `test/webauthn/fake-bin`).

## Teams specifics
These only apply to `teams-ew`; Outlook keeps its own behaviour.

- **Screen sharing on Wayland:** the snap is built from electron-builder's template, whose
  runtime ships no `libpipewire`, so Chromium fell back to X11 capture and shared a black
  screen. `apps/teams/build-scripts/bundle-pipewire.js` (electron-builder `afterPack`) bundles
  the PipeWire client from Ubuntu 22.04 (SHA-256 pinned) and the snap uses `base: core22`.
  The stream still comes from the host through xdg-desktop-portal: on Wayland the system
  picker is the only one shown. System audio is not shared on Linux (Electron supports
  `loopback` audio on Windows/macOS only).
- **Notifications:** `window.Notification` and service-worker `showNotification` are replaced
  in the page's main world (`webFrame.executeJavaScript`, not an inline `<script>`, which a
  page CSP can block) and shown as desktop notifications. Clicking one focuses the window and
  runs Teams' own click handler (opens the chat/call). In-app toasts are deduplicated against
  the Notification API.
- **Links:** only Teams and Microsoft sign-in hosts open inside the app
  (`src/main/teamsLinks.js`, tests in `test/teams/`); every other `http(s)` link, including
  links Teams opens through a blank pop-up, goes to the system browser.
- **Missing connections:** the Store does not auto-connect `camera` / `audio-record`. On the
  first camera/microphone request of a session (joining a call, device settings) the snap checks
  the interfaces listed in `requiredSnapPlugs` (`apps/teams/config.json`) with
  `snapctl is-connected` and, if any is missing, shows a dialog with the `snap connect` commands
  (copy button, "don't show again"). If the check itself fails, no dialog is shown.
- **Local install:** `sudo snap install build/teams/dist/teams-ew_<version>_amd64.snap --dangerous`,
  then connect the interfaces a `--dangerous` install does not auto-connect:
  `sudo snap connect teams-ew:camera`, `teams-ew:audio-record`, `teams-ew:pulseaudio`, `teams-ew:alsa`.

## Project Structure
``` 
    .
    ├── apps/                   # App-specific configurations
    │   ├── teams/             # Teams app files
    │   │   ├── config.json    # App-specific config
    │   │   ├── package.json   # App-specific package info
    │   │   └── icons/         # App icons
    │   └── outlook/           # Outlook app files
    ├── src/                    # Source code for the Electron app
    │   ├── main/              # Main process code
    │   ├── preload/           # Preload scripts
    │   └── main.js            # Entry point
    ├── build.js               # Build script
    ├── dev-run.js             # Development runner script
    └── snapcraft.yaml.template # Template for Snap packaging
```
## Building Snap Packages
The project automatically generates snap packages during the build process. It uses the template specified in `snapcraft.yaml.template` and creates a customized version for each application based on its configuration.
## License
MIT
## Author
Francisco Martins <francisco_jcm_7@hotmail.com>
## Contributing
Contributions are welcome! Please feel free to submit a Pull Request.
For more information, visit the [GitHub repository](https://github.com/0xfcmartins/teams-ew).
