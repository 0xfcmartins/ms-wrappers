// Warn when snap interfaces the app needs are not connected.
//
// Store snaps do not auto-connect camera / audio-record, so a fresh install of
// teams-ew opens fine but calls have no camera or microphone, with no hint why.
// Driven by `requiredSnapPlugs` in the app config: apps without it (Outlook)
// never run any of this.
//
// Fail-safe: only `snapctl is-connected` exit 0 (connected) and 1 (not
// connected) count. Any other outcome (snapctl missing, not in a snap, older
// snapd) means "unknown" and never produces a warning.
const fs = require('fs');
const path = require('path');
const {execFile} = require('child_process');

const STATE_FILE = 'snap-connections.json';

/**
 * @param {string} plug
 * @returns {Promise<boolean|null>} true connected, false not connected, null unknown
 */
function isConnected(plug) {
  return new Promise((resolve) => {
    execFile('snapctl', ['is-connected', plug], {timeout: 5000}, (error) => {
      if (!error) return resolve(true);
      if (error.code === 1) return resolve(false);
      console.warn(`[SnapConnections] Could not check ${plug}: ${error.message}`);
      resolve(null);
    });
  });
}

/**
 * Plugs to warn about: not connected, and not already dismissed by the user.
 * @param {string[]} plugs
 * @param {(plug: string) => Promise<boolean|null>} check
 * @param {string[]} dismissed
 */
async function findMissingPlugs(plugs, check, dismissed = []) {
  const results = await Promise.all(plugs.map(async (plug) => ({plug, connected: await check(plug)})));
  return results
    .filter(({plug, connected}) => connected === false && !dismissed.includes(plug))
    .map(({plug}) => plug);
}

function connectCommands(snapName, plugs) {
  return plugs.map((plug) => `sudo snap connect ${snapName}:${plug}`).join('\n');
}

function readDismissed(stateFile) {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return Array.isArray(state.dismissed) ? state.dismissed.filter((p) => typeof p === 'string') : [];
  } catch {
    return []; // first run or unreadable state: nothing dismissed yet
  }
}

function writeDismissed(stateFile, dismissed) {
  try {
    fs.writeFileSync(stateFile, JSON.stringify({dismissed}, null, 2));
  } catch (error) {
    console.warn('[SnapConnections] Could not save dismissed state:', error.message);
  }
}

const PLUG_PURPOSE = {
  'camera': 'camera in calls',
  'audio-record': 'microphone in calls',
};

async function showMissingDialog({dialog, clipboard}, window, appConfig, missing, stateFile, dismissed) {
  const commands = connectCommands(appConfig.snapName, missing);
  const features = missing.map((plug) => `• ${PLUG_PURPOSE[plug] || plug}`).join('\n');
  console.warn(`[SnapConnections] Not connected: ${missing.join(', ')}`);

  const {response, checkboxChecked} = await dialog.showMessageBox(window, {
    type: 'warning',
    title: appConfig.name,
    message: 'Some permissions are not enabled',
    detail: `${appConfig.name} cannot use:\n${features}\n\n` +
      `Run in a terminal, then restart the app:\n\n${commands}`,
    buttons: ['Copy commands', 'Close'],
    defaultId: 0,
    cancelId: 1,
    checkboxLabel: 'Don\'t show this again',
  });

  if (response === 0) clipboard.writeText(commands);
  if (checkboxChecked) writeDismissed(stateFile, [...new Set([...dismissed, ...missing])]);
}

/**
 * Build the on-demand check. Returns null when there is nothing to check
 * (not running as a snap, or the app config lists no plugs), so callers can
 * skip it entirely.
 *
 * check() is meant to be called when the page asks for camera/microphone
 * (a 'media' permission request, i.e. joining a call or opening device
 * settings). It runs at most once per app session and never overlaps.
 * @param {{app: Electron.App, dialog: Electron.Dialog, clipboard: Electron.Clipboard}} electron
 * @param {() => Electron.BrowserWindow|null} getWindow
 * @param {{snapName: string, name: string, requiredSnapPlugs?: string[]}} appConfig
 */
function createConnectionNotifier(electron, getWindow, appConfig) {
  const plugs = appConfig.requiredSnapPlugs;
  if (!process.env.SNAP || !Array.isArray(plugs) || plugs.length === 0) return null;

  let done = false;
  return {
    check() {
      if (done) return;
      done = true;
      (async () => {
        const stateFile = path.join(electron.app.getPath('userData'), STATE_FILE);
        const dismissed = readDismissed(stateFile);
        const missing = await findMissingPlugs(plugs, isConnected, dismissed);
        const window = getWindow();
        if (missing.length === 0 || !window || window.isDestroyed()) return;
        await showMissingDialog(electron, window, appConfig, missing, stateFile, dismissed);
      })().catch((error) => console.error('[SnapConnections] Check failed:', error));
    },
  };
}

module.exports = {findMissingPlugs, connectCommands, createConnectionNotifier};
