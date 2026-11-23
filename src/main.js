process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

const {setupLogging} = require('./main/logging');
setupLogging();

/**
 * Application configuration schema
 * @typedef {Object} AppConfig
 * @property {string} name - The application name displayed in UI elements and window title
 * @property {string} url - The web URL that the application will load
 * @property {string} iconFile - The filename of the icon used for the application window
 * @property {string} trayIconFile - The filename of the icon used for the application tray
 * @property {string} userAgent - Custom user agent string to use for web requests
 * @property {Object} windowOptions - Configuration options for the application window
 * @property {number} windowOptions.width - Initial window width in pixels
 * @property {number} windowOptions.height - Initial window height in pixels
 * @property {number} windowOptions.minWidth - Minimum allowed window width in pixels
 * @property {number} windowOptions.minHeight - Minimum allowed window height in pixels
 * @property {string[]} permissions - Array of permissions to grant to the web application
 * @property {string} snapName - Application name used for Snap packaging
 * @property {string} snapDescription - Application description used for Snap packaging
 * @property {string} desktopName - Display name used in desktop environments
 * @property {string} desktopCategories - Categories for desktop environment integration
 * @property {boolean} notifications - Enable native notifications
 * @property {string[]} [requiredSnapPlugs] - Snap interfaces to check at startup; a dialog lists the
 *   `snap connect` commands for any that are not connected (see main/snapConnections.js)
 */
const appConfig = require('./app-config.json');

const {app, ipcMain, BrowserWindow, dialog, session, globalShortcut, desktopCapturer, net, Menu} = require('electron');
const path = require('path');
const windowStateKeeper = require('electron-window-state');
const {validateIpcChannel, allowedChannels} = require('./security/ipcValidator');
const screenShare = require('./main/screenShare');
const {applyEnvironment} = require('./main/environment');
const {registerWebAuthn} = require('./main/webauthn');
const teamsLinks = require('./main/teamsLinks');
const {createConnectionNotifier} = require('./main/snapConnections');

const isTeamsApp = appConfig.snapName === 'teams-ew';

// Enhanced error handling
function setupGlobalErrorHandling() {
    process.on('uncaughtException', (error) => {
        console.error('[FATAL] Uncaught Exception:', error);
        dialog.showErrorBox('Fatal Error', 'Application encountered a fatal error and will restart.');
        app.relaunch();
        app.exit(1);
    });

    process.on('unhandledRejection', (reason, promise) => {
        console.error('[ERROR] Unhandled Promise Rejection at:', promise, 'reason:', reason);
    });
}

// Configuration validation
function validateAppConfig(config) {
    const required = ['name', 'url', 'iconFile', 'windowOptions'];
    const missing = required.filter(key => !config[key]);

    if (missing.length > 0) {
        throw new Error(`Missing required config keys: ${missing.join(', ')}`);
    }

    try {
        new URL(config.url);
    } catch {
        throw new Error(`Invalid URL in config: ${config.url}`);
    }

    const { windowOptions } = config;
    if (windowOptions.width < 400 || windowOptions.height < 300) {
        console.warn('[Config] Window dimensions may be too small for proper functionality');
    }

    console.log('[Config] Configuration validated successfully');
}

// Enhanced IPC security with rate limiting
class IPCRateLimiter {
    constructor() {
        this.requests = new Map();
        this.windowLimit = 100;
        this.windowMs = 60000;
    }

    isAllowed(senderId, channel) {
        const now = Date.now();
        const key = `${senderId}-${channel}`;

        if (!this.requests.has(key)) {
            this.requests.set(key, { count: 1, resetTime: now + this.windowMs });
            return true;
        }

        const record = this.requests.get(key);

        if (now > record.resetTime) {
            record.count = 1;
            record.resetTime = now + this.windowMs;
            return true;
        }

        if (record.count >= this.windowLimit) {
            console.warn(`[IPC Security] Rate limit exceeded for ${key}`);
            return false;
        }

        record.count++;
        return true;
    }
}

const ipcRateLimiter = new IPCRateLimiter();

// IPC Security: Add validation wrappers for all IPC handlers
const originalIpcHandle = ipcMain.handle.bind(ipcMain);
const originalIpcOn = ipcMain.on.bind(ipcMain);

ipcMain.handle = (channel, handler) => {
    return originalIpcHandle(channel, (event, ...args) => {
        const senderId = event.sender.id;

        if (!ipcRateLimiter.isAllowed(senderId, channel)) {
            return Promise.reject(new Error('Rate limit exceeded'));
        }

        if (!validateIpcChannel(channel, args.length > 0 ? args[0] : null)) {
            console.error(`[IPC Security] Rejected handle request for channel: ${channel}`);
            return Promise.reject(new Error(`Unauthorized IPC channel: ${channel}`));
        }
        return handler(event, ...args);
    });
};

ipcMain.on = (channel, handler) => {
    return originalIpcOn(channel, (event, ...args) => {
        const senderId = event.sender.id;

        if (!ipcRateLimiter.isAllowed(senderId, channel)) {
            console.warn(`[IPC Security] Rate limited event for channel: ${channel}`);
            return;
        }

        if (!validateIpcChannel(channel, args.length > 0 ? args[0] : null)) {
            console.error(`[IPC Security] Rejected event for channel: ${channel}`);
            return;
        }
        return handler(event, ...args);
    });
};

// Enhanced memory management
function setupEnhancedMemoryManagement() {
    const monitorMemory = () => {
        const usage = process.memoryUsage();
        const mbUsage = {
            rss: Math.round(usage.rss / 1024 / 1024),
            heapTotal: Math.round(usage.heapTotal / 1024 / 1024),
            heapUsed: Math.round(usage.heapUsed / 1024 / 1024),
            external: Math.round(usage.external / 1024 / 1024)
        };

        console.log(`[Memory] RSS: ${mbUsage.rss}MB, Heap: ${mbUsage.heapUsed}/${mbUsage.heapTotal}MB`);

        if (mbUsage.heapUsed > 500 && global.gc) {
            console.log('[Memory] High memory usage detected, triggering GC');
            global.gc();
        }

        if (mbUsage.rss > 1000) {
            console.warn('[Memory] High RSS memory usage detected:', mbUsage.rss, 'MB');
        }
    };

    setInterval(monitorMemory, 120000);
}

// Network connectivity monitoring
function setupNetworkMonitoring(window) {
    const checkConnectivity = async () => {
        try {
            const request = net.request(appConfig.url);
            return new Promise((resolve) => {
                const timeout = setTimeout(() => resolve(false), 5000);
                request.on('response', () => {
                    clearTimeout(timeout);
                    resolve(true);
                });
                request.on('error', () => {
                    clearTimeout(timeout);
                    resolve(false);
                });
                request.end();
            });
        } catch {
            return false;
        }
    };

    setInterval(async () => {
        const isOnline = await checkConnectivity();
        if (window && !window.isDestroyed()) {
            window.webContents.send('connectivity-status', { isOnline });
        }
    }, 30000);
}

let setupTray, setupNotifications;

function loadModules() {
    if (!setupTray) setupTray = require('./main/tray').setupTray;
    if (!setupNotifications) setupNotifications = require('./main/notification').setupNotifications;
}

const icon = path.join(__dirname, 'icons', appConfig.iconFile);
const trayIcon = path.join(__dirname, 'icons', appConfig.trayIconFile);

// Fix for shared memory issues in sandboxed Linux environments.
// This is a common problem in containers or with some Snap configurations.
if (process.platform === 'linux') {
    app.commandLine.appendSwitch('no-zygote');
    // Add flags to address potential graphics conflicts
    app.commandLine.appendSwitch('disable-gpu-sandbox');
    app.commandLine.appendSwitch('disable-software-rasterizer');
}

app.name = appConfig.name;

const {isSnap} = applyEnvironment(app, appConfig);

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
    app.quit();
} else {

    let mainWindow = null;
    let notificationApi = null;
    let connectionNotifier = null;

    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            if (!mainWindow.isVisible()) mainWindow.show();
            mainWindow.focus();
        }
    });

    // Electron exposes no navigation UI and this app calls removeMenu(), so without these
    // helpers any page that dead-ends - an authentication step the wrapper cannot complete,
    // an error page - is an inescapable block. navigationHistory is Electron >= 32; the
    // legacy methods stay as a fallback.
    function canGoBack(wc) {
        return wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack();
    }

    function canGoForward(wc) {
        return wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward();
    }

    function goBack(wc) {
        if (!canGoBack(wc)) {
            return;
        }
        if (wc.navigationHistory) {
            wc.navigationHistory.goBack();
        } else {
            wc.goBack();
        }
    }

    function goForward(wc) {
        if (!canGoForward(wc)) {
            return;
        }
        if (wc.navigationHistory) {
            wc.navigationHistory.goForward();
        } else {
            wc.goForward();
        }
    }

    function setupZoomControls(window) {

        const zoomIn = () => {
            const currentZoom = window.webContents.getZoomLevel();
            const newZoom = Math.min(currentZoom + 0.5, 3);
            window.webContents.setZoomLevel(newZoom);
            console.log(`Zoom level: ${newZoom}`);
        };

        const zoomOut = () => {
            const currentZoom = window.webContents.getZoomLevel();
            const newZoom = Math.max(currentZoom - 0.5, -3);
            window.webContents.setZoomLevel(newZoom);
            console.log(`Zoom level: ${newZoom}`);
        };

        const resetZoom = () => {
            window.webContents.setZoomLevel(0);
            console.log(`Zoom level reset to: 0`);
        };

        global.resetZoom = resetZoom;

        window.webContents.on('before-input-event', (event, input) => {
            // History navigation: the only keyboard escape from a dead-end page.
            if (input.type === 'keyDown' && input.alt && !input.control && !input.meta) {
                if (input.key === 'ArrowLeft') {
                    event.preventDefault();
                    goBack(window.webContents);
                    return;
                }
                if (input.key === 'ArrowRight') {
                    event.preventDefault();
                    goForward(window.webContents);
                    return;
                }
            }

            // DevTools shortcut
            if ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i') {
                if (input.type === 'keyDown') {
                    window.webContents.openDevTools({ mode: 'detach' });
                    event.preventDefault();
                }
            }
            if (input.key === 'F12') {
                if (input.type === 'keyDown') {
                    window.webContents.openDevTools({ mode: 'detach' });
                    event.preventDefault();
                }
            }

            if (input.control || input.meta) {
                switch (input.key) {
                    case '=':
                    case '+':
                        if (input.type === 'keyDown') {
                            event.preventDefault();
                            zoomIn();
                        }
                        break;
                    case '-':
                        if (input.type === 'keyDown') {
                            event.preventDefault();
                            zoomOut();
                        }
                        break;
                    case '0':
                        if (input.type === 'keyDown') {
                            event.preventDefault();
                            resetZoom();
                        }
                        break;
                }
            }
        });

        window.webContents.on('zoom-changed', (event, zoomDirection) => {
            const currentZoom = window.webContents.getZoomLevel();
            if (zoomDirection === 'in') {
                const newZoom = Math.min(currentZoom + 0.5, 3);
                window.webContents.setZoomLevel(newZoom);
                console.log(`Mouse zoom in - level: ${newZoom}`);
            } else if (zoomDirection === 'out') {
                const newZoom = Math.max(currentZoom - 0.5, -3);
                window.webContents.setZoomLevel(newZoom);
                console.log(`Mouse zoom out - level: ${newZoom}`);
            }
        });

        window.webContents.once('dom-ready', () => {
            window.webContents.executeJavaScript(`
        document.addEventListener('wheel', (e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const zoomDirection = e.deltaY < 0 ? 'in' : 'out';
            window.electron?.zoomChange?.(zoomDirection);
          }
        }, { passive: false });
      `).catch(err => console.log('Error injecting zoom script:', err));
        });

        console.log('Zoom controls setup completed');
    }

    function createWindow() {
        try {
            const mainWindowState = windowStateKeeper({
                defaultWidth: appConfig.windowOptions.width,
                defaultHeight: appConfig.windowOptions.height,
                file: 'window-state.json'
            });

            mainWindow = new BrowserWindow({
                x: mainWindowState.x,
                y: mainWindowState.y,
                width: mainWindowState.width,
                height: mainWindowState.height,
                minWidth: appConfig.windowOptions.minWidth,
                minHeight: appConfig.windowOptions.minHeight,
                icon: icon,
                title: appConfig.name,
                show: false,
                backgroundColor: '#ffffff', // Set background color to verify window presence
                webPreferences: {
                    plugins: true, // Enable plugin support for Widevine DRM
                    nodeIntegration: false,
                    contextIsolation: true,
                    preload: path.resolve(__dirname, 'preload', 'index.js'),
                    autoplayPolicy: 'user-gesture-required',
                    partition: 'persist:' + appConfig.snapName,
                    webgl: true,
                    allowRunningInsecureContent: false,
                    webSecurity: true,
                    backgroundThrottling: false,
                    offscreen: false,
                    zoomFactor: 1.0,
                },
            });

            const targetSession = mainWindow.webContents.session;

            targetSession.webRequest.onBeforeSendHeaders(
                (details, callback) => {
                    const url = details.url;
                    // Only override Origin and Referer for Microsoft-related requests to avoid ERR_BLOCKED_BY_RESPONSE
                    if (url.includes('microsoft.com') || url.includes('office.com') || url.includes('office365.com') || url.includes('live.com') || url.includes('msftauth.net') || url.includes('msauth.net')) {
                        // Origin must be scheme://host only (no path), otherwise MS auth endpoints reject the request
                        details.requestHeaders['Origin'] = new URL(appConfig.url).origin;
                        details.requestHeaders['Referer'] = appConfig.url;
                    }
                    callback({requestHeaders: details.requestHeaders});
                }
            );

            // setUserAgent() only affects this webContents: authentication pop-ups opened
            // through setWindowOpenHandler fall back to the session default, which announces
            // "<snapName>/<version> ... Electron/<version>" to Microsoft's sign-in stack.
            // Pin it on the session so every webContents in it agrees.
            targetSession.setUserAgent(appConfig.userAgent);
            mainWindow.webContents.setUserAgent(appConfig.userAgent);
            // Only apps with `requiredSnapPlugs` (teams-ew) get a notifier; null otherwise.
            // The first camera/microphone request (joining a call, device settings)
            // checks the snap connections, so the warning shows when it matters.
            // On Wayland 'use-fake-ui-for-media-stream' auto-grants media without
            // reaching this handler, so the page's getUserMedia() also reports it
            // ('media-requested', see preload).
            const {clipboard} = require('electron');
            connectionNotifier = createConnectionNotifier(
                {app, dialog, clipboard}, () => mainWindow, appConfig);

            mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
                console.log(`Permission requested: ${permission}`);
                const allowedPermissions = appConfig.permissions || [];

                if (permission === 'media' && connectionNotifier) {
                    connectionNotifier.check();
                }

                if (permission === 'camera' || permission === 'microphone') {
                    console.log(`Permission ${permission} allowed (required for video calls)`);
                    callback(true);
                    return;
                }

                const allowed = allowedPermissions.includes(permission);
                console.log(`Permission ${permission} ${allowed ? 'allowed' : 'denied'}`);
                callback(allowed);
            });

            if (appConfig.snapName === 'teams-ew') {
                // Set up screen sharing via extracted module
                screenShare.init(mainWindow);
            }

            mainWindow.webContents.on('console-message', (event, level, message) => {
                if (message && message.includes('Uncaught (in promise) AbortError: Registration failed - push service not available')) {
                    // Call the notifier directly rather than faking an IPC event: ipcMain.on
                    // handlers here are wrapped for IPC security and read event.sender.id,
                    // which throws when there's no real sender (e.g. via ipcMain.emit(..., null, ...)).
                    if (notificationApi) {
                        notificationApi.showAppNotification(
                            'System notifications are inactive',
                            'Please switch application notification mode to "Alert" for proper notifications.'
                        );
                    }
                }
            });

            mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
                const responseHeaders = { ...details.responseHeaders };
                // Strip embedding-blocker headers but keep Microsoft's own CSP intact.
                Object.keys(responseHeaders).forEach(key => {
                    const lowerKey = key.toLowerCase();
                    if (lowerKey === 'x-frame-options' ||
                        lowerKey === 'cross-origin-opener-policy' ||
                        lowerKey === 'cross-origin-resource-policy') {
                        delete responseHeaders[key];
                    }
                });

                callback({ responseHeaders });
            });

            mainWindow.loadURL(appConfig.url, {
                userAgent: appConfig.userAgent,
                httpReferrer: appConfig.url
            }).catch(r => console.error('Error loading URL:', r));

            mainWindow.webContents.once('ready-to-show', () => {
                const bounds = mainWindow.getBounds();
                console.log(`[Window] Main window ready to show at ${bounds.x},${bounds.y} (${bounds.width}x${bounds.height})`);
                if (mainWindow) {
                    mainWindow.show();
                    mainWindow.focus();
                }
            });

            mainWindow.webContents.on('did-finish-load', () => {
                console.log('[Window] Main window finished loading');
                if (mainWindow && !mainWindow.isVisible()) {
                    mainWindow.show();
                }
                // Log window visibility state
                console.log(`[Window] Visibility: ${mainWindow.isVisible()}, Focused: ${mainWindow.isFocused()}`);
            });

            mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
                console.error(`[Window] Main window failed to load: ${errorDescription} (${errorCode}) at ${validatedURL}`);
            });

            mainWindow.removeMenu();

            // Setup context menu for editable fields and selections to support right-click across devices
            mainWindow.webContents.on('context-menu', (event, params) => {
                const { isEditable, selectionText, misspelledWord, dictionarySuggestions } = params;
                const template = [];

                // Spelling suggestions
                if (misspelledWord && Array.isArray(dictionarySuggestions) && dictionarySuggestions.length) {
                    for (const suggestion of dictionarySuggestions.slice(0, 6)) {
                        template.push({
                            label: suggestion,
                            click: () => mainWindow.webContents.replaceMisspelling(suggestion),
                        });
                    }
                    template.push({ type: 'separator' });
                }

                if (isEditable) {
                    template.push(
                        { role: 'undo' },
                        { role: 'redo' },
                        { type: 'separator' },
                        { role: 'cut' },
                        { role: 'copy' },
                        { role: 'paste' },
                        { role: 'pasteAndMatchStyle' },
                        { type: 'separator' },
                        { role: 'selectAll' },
                    );
                } else if (selectionText && selectionText.trim().length > 0) {
                    template.push(
                        { role: 'copy' },
                        { type: 'separator' },
                        { role: 'selectAll' },
                    );
                }

                // Always offer navigation. Previously this handler returned without showing
                // anything when nothing was editable and nothing selected - which is exactly
                // the state of a stuck authentication page, leaving no affordance at all.
                const wc = mainWindow.webContents;
                if (template.length > 0) {
                    template.push({ type: 'separator' });
                }
                template.push(
                    { label: 'Back', enabled: canGoBack(wc), click: () => goBack(wc) },
                    { label: 'Forward', enabled: canGoForward(wc), click: () => goForward(wc) },
                    { label: 'Reload', click: () => wc.reload() },
                );

                const menu = Menu.buildFromTemplate(template);
                menu.popup({ window: mainWindow });
            });

            mainWindow.on('focus', () => {
                if (process.platform === 'win32') {
                    mainWindow.flashFrame(false);
                }
            });

            mainWindow.on('closed', () => {
                mainWindow = null;
                globalShortcut.unregisterAll();
            });

            // Removed redundant onBeforeSendHeaders call

            mainWindow.on('resize', () => {
                mainWindowState.saveState(mainWindow);
            });

            mainWindow.on('move', () => {
                mainWindowState.saveState(mainWindow);
            });

            mainWindowState.manage(mainWindow);

            if (!appConfig.notifications) {
                console.log('Notifications disabled');
                session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
                    const allowedPermissions = appConfig.permissions || [];

                    if (permission === 'camera' || permission === 'microphone') {
                        console.log(`Default session permission ${permission} allowed (required for video calls)`);
                        callback(true);
                        return;
                    }

                    if (permission === 'notifications' || permission === 'push' || allowedPermissions.includes(permission)) {
                        callback(true);
                    } else {
                        callback(false);
                    }
                });
            }

            setupZoomControls(mainWindow);
            setupExternalLinks(mainWindow);
            setupCloseEvent(mainWindow);
            setupNetworkMonitoring(mainWindow);
            setupWindowShortcuts(mainWindow);

            if (!isSnap) {
                enableLightPerformanceMode();
            }
            // Setup download management for this window's session
            setupDownloadHandler(mainWindow);

            return mainWindow;

        } catch (error) {
            console.error('[Window] Failed to create window:', error);

            // Fallback window creation
            const fallbackWindow = new BrowserWindow({
                width: 1200,
                height: 800,
                icon: icon,
                show: false,
                webPreferences: {
                    nodeIntegration: false,
                    contextIsolation: true,
                    webSecurity: true,
                }
            });

            fallbackWindow.loadURL(appConfig.url);
            console.log('[Window] Created fallback window');
            fallbackWindow.show();
            return fallbackWindow;
        }
    }

    function getOrCreateMainWindow() {
        if (!mainWindow) {
            createWindow();
        }
        return mainWindow;
    }

    // Extra top-level windows opened via hotkey (e.g. a second mail window, or
    // a calendar navigated to manually). Unlike mainWindow these close for real
    // instead of hiding to tray, and there can be any number of them.
    const secondaryWindows = new Set();

    function createSecondaryWindow(targetUrl) {
        const secondaryWindow = new BrowserWindow({
            width: appConfig.windowOptions.width,
            height: appConfig.windowOptions.height,
            minWidth: appConfig.windowOptions.minWidth,
            minHeight: appConfig.windowOptions.minHeight,
            icon: icon,
            title: appConfig.name,
            show: false,
            backgroundColor: '#ffffff',
            webPreferences: {
                plugins: true,
                nodeIntegration: false,
                contextIsolation: true,
                preload: path.resolve(__dirname, 'preload', 'index.js'),
                autoplayPolicy: 'user-gesture-required',
                // Same persisted partition as mainWindow, so the new window
                // reuses the existing O365 session instead of prompting login again.
                partition: 'persist:' + appConfig.snapName,
                webgl: true,
                allowRunningInsecureContent: false,
                webSecurity: true,
                backgroundThrottling: false,
                offscreen: false,
                zoomFactor: 1.0,
            },
        });

        secondaryWindow.webContents.setUserAgent(appConfig.userAgent);
        secondaryWindow.removeMenu();

        secondaryWindow.loadURL(targetUrl, {
            userAgent: appConfig.userAgent,
            httpReferrer: appConfig.url
        }).catch(err => console.error('[Window] Error loading secondary window URL:', err));

        secondaryWindow.webContents.once('ready-to-show', () => {
            secondaryWindow.show();
            secondaryWindow.focus();
        });

        secondaryWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
            console.error(`[Window] Secondary window failed to load: ${errorDescription} (${errorCode}) at ${validatedURL}`);
        });

        setupZoomControls(secondaryWindow);
        setupExternalLinks(secondaryWindow);
        setupDownloadHandler(secondaryWindow);
        setupWindowShortcuts(secondaryWindow);

        secondaryWindows.add(secondaryWindow);
        secondaryWindow.on('closed', () => {
            secondaryWindows.delete(secondaryWindow);
        });

        console.log(`[Window] Opened secondary window: ${targetUrl}`);
        return secondaryWindow;
    }

    // Outlook's own compose pane has a "pop out" button (id="popoutCompose",
    // aria-label "Isolar"/"Pop out" depending on locale — the id is stable
    // across locales) that calls window.open('about:blank', ...) and renders
    // the standalone compose UI into it directly. That popup is created by our
    // own setWindowOpenHandler/did-create-window path below (about:blank is
    // already allowed there), so we get Outlook's real standalone compose
    // window — same session, same styling — just by driving that button
    // ourselves from a hidden helper window instead of guessing a URL for it.
    function openStandaloneComposeWindow() {
        const helper = new BrowserWindow({
            width: appConfig.windowOptions.width,
            height: appConfig.windowOptions.height,
            show: false,
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                preload: path.resolve(__dirname, 'preload', 'index.js'),
                partition: 'persist:' + appConfig.snapName,
                webSecurity: true,
            },
        });

        // So the popped-out compose window (a child of this helper) gets the same
        // session/zoom/download handling as any other window we open.
        setupExternalLinks(helper);

        helper.loadURL(appConfig.url, {
            userAgent: appConfig.userAgent,
            httpReferrer: appConfig.url
        }).catch(err => console.error('[Window] Error loading compose helper URL:', err));

        helper.webContents.once('did-finish-load', () => {
            setTimeout(async () => {
                try {
                    // Outlook's own single-key "N" shortcut opens the compose pane.
                    helper.webContents.sendInputEvent({type: 'keyDown', keyCode: 'N'});
                    helper.webContents.sendInputEvent({type: 'char', keyCode: 'N'});
                    helper.webContents.sendInputEvent({type: 'keyUp', keyCode: 'N'});

                    // Wait for the compose pane's pop-out button to render, then click it.
                    const clicked = await helper.webContents.executeJavaScript(`
                        new Promise((resolve) => {
                            const deadline = Date.now() + 8000;
                            (function poll() {
                                const btn = document.getElementById('popoutCompose');
                                if (btn) {
                                    btn.click();
                                    resolve(true);
                                } else if (Date.now() > deadline) {
                                    resolve(false);
                                } else {
                                    setTimeout(poll, 150);
                                }
                            })();
                        });
                    `);
                    if (!clicked) {
                        console.error('[Window] Timed out waiting for Outlook\'s pop-out compose button');
                    }
                } catch (err) {
                    console.error('[Window] Error driving compose pop-out:', err);
                } finally {
                    // Only needed to get Outlook to open the real popout window above.
                    if (!helper.isDestroyed()) helper.close();
                }
            }, 2000);
        });
    }

    // In-window hotkeys for multi-window workflows (only active while the
    // window itself is focused, unlike an OS-wide globalShortcut).
    function setupWindowShortcuts(window) {
        window.webContents.on('before-input-event', (event, input) => {
            if (input.type !== 'keyDown' || !(input.control || input.meta) || !input.shift) {
                return;
            }

            const key = input.key.toLowerCase();
            if (key === 'n') {
                event.preventDefault();
                createSecondaryWindow(appConfig.url);
            } else if (key === 'm' && appConfig.snapName === 'outlook-ew') {
                event.preventDefault();
                openStandaloneComposeWindow();
            }
        });
    }

    function setupDownloadHandler(window) {
        const targetSession = window ? window.webContents.session : session.defaultSession;
        targetSession.on('will-download', (event, item) => {
            const fileName = item.getFilename();
            const totalBytes = item.getTotalBytes();

            // item.setSavePath() must be called synchronously here, so we can't await
            // our own dialog first — doing so leaves Electron's built-in save dialog
            // to fire as a fallback, producing two prompts. setSaveDialogOptions()
            // lets Electron show a single dialog with our title/default path instead.
            item.setSaveDialogOptions({
                title: 'Save Download',
                defaultPath: path.join(app.getPath('downloads'), fileName)
            });
            console.log(`Starting download of ${fileName}`);

            item.on('updated', (event, state) => {
                if (state === 'interrupted') {
                    console.log('Download interrupted.');
                } else if (state === 'progressing') {
                    console.log(`Progress: ${item.getReceivedBytes()} / ${totalBytes}`);
                }
            });

            item.once('done', (event, state) => {
                if (state === 'completed') {
                    console.log(`Download saved to ${item.getSavePath()}`);
                } else if (state === 'cancelled') {
                    console.log('Download canceled by the user.');
                } else {
                    console.error(`Download failed: ${state}`);
                }
            });
        });
    }

    function setupExternalLinks(window) {
        const {shell} = require('electron');

        const openExternalUrl = (url) => {
            shell.openExternal(url).catch(err => console.error('Error loading URL:', err));
            return {action: 'deny'};
        };

        const inAppWindowOptions = () => ({
            icon,
            title: appConfig.name,
            frame: true,
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: true,
                preload: path.resolve(__dirname, 'preload', 'index.js'),
                partition: 'persist:' + appConfig.snapName,
                webSecurity: true,
            }
        });

        // Teams: only Teams and Microsoft sign-in stay in-app (src/main/teamsLinks.js).
        const handleTeamsWindowOpen = (details) => {
            switch (teamsLinks.classifyWindowOpen(details.url)) {
            case 'popup':
            case 'internal':
                return {action: 'allow', overrideBrowserWindowOptions: inAppWindowOptions()};
            case 'external':
                return openExternalUrl(details.url);
            default:
                return {action: 'deny'};
            }
        };

        // Teams opens many plain links as window.open('about:blank') and then sets
        // the new window's location. Catch that first navigation and send it to the
        // browser instead, closing the empty pop-up it leaves behind. Real pop-outs
        // (chat, meeting) render into the blank window and never navigate away.
        const guardTeamsBlankPopup = (childWindow) => {
            let lastRedirected = '';
            const sendToBrowser = (url) => {
                lastRedirected = url;
                openExternalUrl(url);
                const current = childWindow.webContents.getURL();
                if (teamsLinks.isBlankUrl(current) && !childWindow.isDestroyed()) {
                    childWindow.close();
                }
            };
            childWindow.webContents.on('will-navigate', (event, url) => {
                if (!teamsLinks.isExternalUrl(url)) return;
                event.preventDefault();
                sendToBrowser(url);
            });
            // Fallback for navigations started by the opener, in case they do not
            // surface as will-navigate on the child.
            childWindow.webContents.on('did-start-navigation', (event, legacyUrl, isInPlace, legacyIsMainFrame) => {
                const url = event.url ?? legacyUrl;
                const isMainFrame = event.isMainFrame ?? legacyIsMainFrame;
                if (!isMainFrame || url === lastRedirected || !teamsLinks.isExternalUrl(url)) return;
                childWindow.webContents.stop();
                sendToBrowser(url);
            });
        };

        window.webContents.setWindowOpenHandler((details) => {
            if (isTeamsApp) {
                return handleTeamsWindowOpen(details);
            }

            const allowedUrls = [
                new URL(appConfig.url).hostname,
                'login.microsoftonline.com',
                'about:blank'
            ];

            const forceNewWindowUrls = [
                'statics.teams.cdn.office.net/evergreen-assets/safelinks'
            ];

            if (forceNewWindowUrls.some(url => details.url.includes(url))) {
                return openExternalUrl(details.url);
            }

            if (allowedUrls.some(url => details.url.includes(url))) {
                return {
                    action: 'allow',
                    overrideBrowserWindowOptions: {
                        icon,
                        title: appConfig.name,
                        frame: true,
                        webPreferences: {
                            nodeIntegration: false,
                            contextIsolation: true,
                            preload: path.resolve(__dirname, 'preload', 'index.js'),
                            // Without this, popups (e.g. OWA's "open calendar in new
                            // window") fall back to Electron's default session and
                            // prompt for O365 login again instead of reusing this one.
                            partition: 'persist:' + appConfig.snapName,
                            webSecurity: true,
                        }
                    }
                };
            }

            if (details.url.startsWith('https://') || details.url.startsWith('http://')) {
                return openExternalUrl(details.url);
            }

            return {action: 'deny'};
        });

        // Configure windows the page opens itself (e.g. a calendar/compose pop-out)
        // the same way we configure our own windows, instead of leaving them with
        // Electron's bare defaults.
        window.webContents.on('did-create-window', (childWindow, details) => {
            if (isTeamsApp && teamsLinks.isBlankUrl(details.url)) {
                guardTeamsBlankPopup(childWindow);
            }
            childWindow.removeMenu();
            childWindow.webContents.setUserAgent(appConfig.userAgent);
            setupZoomControls(childWindow);
            setupExternalLinks(childWindow);
            setupDownloadHandler(childWindow);
            setupWindowShortcuts(childWindow);
        });
    }

    function setupCloseEvent(mainWindow) {
        mainWindow.on('close', (event) => {
            if (!app.isQuitting) {
                event.preventDefault();
                mainWindow.hide();
                return false;
            }
            return true;
        });

        app.isQuitting = false;
    }

    app.whenReady().then(async () => {
        try {
            // Setup error handling first
            setupGlobalErrorHandling();

            // Validate configuration
            validateAppConfig(appConfig);

            // Setup enhanced memory management
            setupEnhancedMemoryManagement();

            session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
                const responseHeaders = { ...details.responseHeaders };
                // Strip embedding-blocker headers but keep Microsoft's own CSP intact.
                Object.keys(responseHeaders).forEach(key => {
                    const lowerKey = key.toLowerCase();
                    if (lowerKey === 'x-frame-options' ||
                        lowerKey === 'cross-origin-opener-policy' ||
                        lowerKey === 'cross-origin-resource-policy') {
                        delete responseHeaders[key];
                    }
                });

                callback({
                    responseHeaders: {
                        ...responseHeaders,
                        'X-Content-Type-Options': ['nosniff']
                    }
                });
            });

            await session.defaultSession.clearCache();

            // Log allowlisted IPC channels count for security audit
            console.log(`[IPC Security] Initialized with ${allowedChannels.size} allowlisted channels`);

            // IPC Handlers for screen sharing and preview management
            setupScreenSharingIpcHandlers();

            ipcMain.on('media-requested', () => {
                if (connectionNotifier) connectionNotifier.check();
            });

            // FIDO2 security keys on sign-in pages; must be registered before any page loads
            registerWebAuthn(ipcMain);

            // Request media access early on macOS to avoid mid-call prompts
            if (process.platform === 'darwin') {
                requestMediaAccess();
            }

            loadModules();
            mainWindow = getOrCreateMainWindow();

            await setupTray(mainWindow, {
                name: appConfig.name,
                iconPath: trayIcon
            });

            notificationApi = setupNotifications(mainWindow, icon);

            setInterval(() => {
                if (global.gc) {
                    global.gc();
                }
            }, 60000);

            console.log('[App] Application initialized successfully');

        } catch (error) {
            console.error('[App] Failed to initialize application:', error);
            app.quit();
        }
    });

    function enableLightPerformanceMode() {
        mainWindow.webContents.executeJavaScript(`
    document.documentElement.style.setProperty('--animation-duration', '0s');
    document.querySelectorAll('img').forEach(img => {
      img.style.imageRendering = 'auto';
    });`).catch(r => console.error('Error executing JS:', r));
    }

    // Enhanced screen sharing IPC handlers with error handling
    function setupScreenSharingIpcHandlers() {
        // Enhanced desktop capturer with error handling
        ipcMain.handle("get-screen-sources-safe", async () => {
            try {
                const sources = await desktopCapturer.getSources({
                    types: ['window', 'screen'],
                    thumbnailSize: { width: 300, height: 300 },
                    fetchWindowIcons: true
                });

                // Filter out system windows that might cause issues
                const filteredSources = sources.filter(source => {
                    return !source.name.includes('loginwindow') &&
                        !source.name.includes('WindowServer') &&
                        source.name.trim().length > 0;
                });

                return filteredSources.map(source => ({
                    id: source.id,
                    name: source.name,
                    thumbnail: source.thumbnail.toDataURL()
                }));
            } catch (error) {
                console.error('[ScreenShare] Error getting sources:', error);
                return [];
            }
        });

        // The rest of the screen-sharing IPC surface (trigger/stop/status/stream/
        // screen/desktop-capturer-get-sources) is implemented in screenShare.js,
        // which is also what screenShare.init() wires the actual StreamSelector
        // instance into. This used to be duplicated here with its own bare
        // `streamSelector`/`previewWindow` references that were never declared
        // in this file, so triggering screen share threw a ReferenceError.
        screenShare.setupIpcHandlers(ipcMain);
    }

    // macOS media permissions handler
    async function requestMediaAccess() {
        if (process.platform !== 'darwin') {
            return;
        }

        const {systemPreferences} = require('electron');

        ['camera', 'microphone'].forEach(async (permission) => {
            try {
                const status = await systemPreferences.askForMediaAccess(permission);
                console.log(`[macOS Permissions] ${permission} access status: ${status}`);
            } catch (error) {
                console.error(`[macOS Permissions] Error requesting ${permission} access:`, error);
            }
        });
    }

    app.on('window-all-closed', () => {
        globalShortcut.unregisterAll();

        if (process.platform !== 'darwin') {
            app.quit();
        }
    });

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            mainWindow = createWindow();
        }
    });

    app.on('will-quit', () => {
        globalShortcut.unregisterAll();
    });
}