// electron-builder afterPack hook (teams-ew only).
//
// Why: the snap is built from electron-builder's prebuilt template, whose
// runtime (gnome-3-28-1804) ships no libpipewire. On a Wayland session
// Chromium's screen capturer dlopen()s libpipewire-0.3.so.0, fails, falls back
// to X11 capture through XWayland and shares a black / empty screen.
//
// What: bundle the PipeWire *client* side (library, client modules, SPA support
// plugins, client config) from Ubuntu 22.04 (jammy), matching the snap's core22
// base. The capture stream itself still comes from the host through
// xdg-desktop-portal (ScreenCast), which hands the app a PipeWire fd, so no
// extra snap plug is needed for it.
//
// Layout produced inside the app dir ($SNAP at runtime):
//   libpipewire-0.3.so.0                 next to the Electron binary (RPATH $ORIGIN)
//   pipewire/modules/*.so                PIPEWIRE_MODULE_DIR (also on LD_LIBRARY_PATH:
//                                        client-node links protocol-native by name)
//   pipewire/spa-0.2/{support,videoconvert}/*.so   SPA_PLUGIN_DIR
//   pipewire/conf/client{,-rt}.conf      PIPEWIRE_CONFIG_DIR
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {execFileSync} = require('child_process');

const VERSION = '0.3.48-1ubuntu3.2';
const TRIPLET = 'x86_64-linux-gnu';
const BASE_URL = 'https://launchpad.net/ubuntu/+archive/primary/+files/';

// SHA-256 pinned from the Launchpad files; a mismatch aborts the build.
const PACKAGES = {
  [`libpipewire-0.3-0_${VERSION}_amd64.deb`]: 'e0e1b8d194994c0859a9131284344fc30101a0b00aaa823576f2096fa24bdfe5',
  [`libpipewire-0.3-modules_${VERSION}_amd64.deb`]: 'f70c89ac73ade1d409762112800b3485ee6f93a9c1d22c0829255131a783f453',
  [`libspa-0.2-modules_${VERSION}_amd64.deb`]: '2a457174722ca57b6f92a0141548a63702c235e4b1f6f9379f10954e680ef8b2',
  [`pipewire-bin_${VERSION}_amd64.deb`]: 'b7aea828ee8d72a100a39db1ed1f690adb62b71a8008090493609cf80114d84a',
};

const CLIENT_MODULES = ['rt', 'protocol-native', 'client-node', 'client-device', 'adapter', 'metadata', 'session-manager'];
const SPA_DIRS = ['support', 'videoconvert'];
const CONF_FILES = ['client.conf', 'client-rt.conf'];

// electron-builder's Arch enum: 1 = x64.
const ARCH_X64 = 1;

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const DOWNLOAD_ATTEMPTS = 3;

async function download(name, dest) {
  let lastError = null;
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(BASE_URL + name);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      fs.writeFileSync(dest, Buffer.from(await response.arrayBuffer()));
      return;
    } catch (error) {
      lastError = error;
      console.warn(`[pipewire] Download of ${name} failed (attempt ${attempt}/${DOWNLOAD_ATTEMPTS}): ${error.message}`);
      if (attempt < DOWNLOAD_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
  throw new Error(`[pipewire] Download failed for ${name}: ${lastError.message}`, {cause: lastError});
}

// Outside the build dir (build.js rebuilds it from scratch), so the pinned
// .deb files are downloaded once per machine.
function cacheRoot() {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'ms-wrappers', 'pipewire');
}

async function fetchVerified(cacheDir, name, expectedHash) {
  const file = path.join(cacheDir, name);
  if (!fs.existsSync(file) || sha256(file) !== expectedHash) {
    console.log(`[pipewire] Downloading ${name}`);
    await download(name, file);
  }
  const actual = sha256(file);
  if (actual !== expectedHash) {
    fs.rmSync(file, {force: true});
    throw new Error(`[pipewire] SHA-256 mismatch for ${name}: expected ${expectedHash}, got ${actual}`);
  }
  return file;
}

function copyInto(src, destDir, destName = path.basename(src)) {
  if (!fs.existsSync(src)) {
    throw new Error(`[pipewire] Expected file missing from package: ${src}`);
  }
  fs.mkdirSync(destDir, {recursive: true});
  // copyFileSync dereferences symlinks, so a .so.0 -> .so.0.348.0 link lands as the real file.
  fs.copyFileSync(src, path.join(destDir, destName));
}

exports.default = async function bundlePipewire(context) {
  if (context.electronPlatformName !== 'linux') return;
  if (context.arch !== ARCH_X64) {
    console.warn('[pipewire] No pinned PipeWire packages for this arch; Wayland screen sharing stays unavailable.');
    return;
  }

  const cacheDir = cacheRoot();
  const extractDir = path.join(cacheDir, 'extract');
  fs.mkdirSync(cacheDir, {recursive: true});
  fs.rmSync(extractDir, {recursive: true, force: true});
  fs.mkdirSync(extractDir, {recursive: true});

  for (const [name, hash] of Object.entries(PACKAGES)) {
    const deb = await fetchVerified(cacheDir, name, hash);
    execFileSync('dpkg-deb', ['-x', deb, extractDir], {stdio: 'inherit'});
  }

  const libDir = path.join(extractDir, 'usr', 'lib', TRIPLET);
  const outDir = context.appOutDir;
  const pwOut = path.join(outDir, 'pipewire');
  fs.rmSync(pwOut, {recursive: true, force: true});

  copyInto(path.join(libDir, 'libpipewire-0.3.so.0'), outDir);

  for (const module of CLIENT_MODULES) {
    copyInto(path.join(libDir, 'pipewire-0.3', `libpipewire-module-${module}.so`), path.join(pwOut, 'modules'));
  }

  for (const dir of SPA_DIRS) {
    const srcDir = path.join(libDir, 'spa-0.2', dir);
    for (const file of fs.readdirSync(srcDir).filter((f) => f.endsWith('.so'))) {
      copyInto(path.join(srcDir, file), path.join(pwOut, 'spa-0.2', dir));
    }
  }

  for (const conf of CONF_FILES) {
    copyInto(path.join(extractDir, 'usr', 'share', 'pipewire', conf), path.join(pwOut, 'conf'));
  }

  // Expat (MIT) + LGPL-2.1+: ship each package's copyright file with the binaries.
  for (const name of Object.keys(PACKAGES)) {
    const pkg = name.split('_')[0];
    copyInto(path.join(extractDir, 'usr', 'share', 'doc', pkg, 'copyright'), path.join(pwOut, 'licenses'), `${pkg}.copyright`);
  }

  console.log(`[pipewire] Bundled PipeWire ${VERSION} client into ${outDir}`);
};
