const {Notification, ipcMain, nativeImage} = require('electron');
const path = require('path');

// Snap/systemd capture stdout into the journal, so logging raw notification
// text (sender, subject, message body) by default would put private mail
// content into logs the user never asked to persist. Only log it when the
// app is explicitly launched with --debug.
const DEBUG = process.argv.includes('--debug');

function setupNotifications(mainWindow, iconPath) {

  // onClick (optional) runs after the window is focused; Teams uses it to hand
  // the click back to the page's own Notification handler.
  function showAppNotification(title, body, onClick) {
    try {
      const notificationIcon = iconPath ? nativeImage.createFromPath(iconPath) : null;
      if (!notificationIcon || notificationIcon.isEmpty()) {
        console.warn(`[Notification] Icon failed to load from path: ${iconPath}`);
      }

      const notification = new Notification({
        title: title,
        body: body,
        silent: false,
        icon: notificationIcon,
        hasReply: false
      });

      notification.on('click', () => {
        console.log('Notification clicked, focusing app window');
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
          console.log('Window focused successfully');
        } else {
          console.log('No valid window found to focus');
        }
        if (typeof onClick === 'function') {
          try {
            onClick();
          } catch (error) {
            console.error('Notification click callback failed:', error);
          }
        }
      });
      
      notification.show();

      setTimeout(() => {
        notification.close();
      }, 10000);

      console.log('Electron notification shown with click handler');
    } catch (error) {
      console.error('Notification error:', error);
    }
  }

  ipcMain.on('new-notification', (event, data) => {
    if (DEBUG) {
      console.log('Received notification request:', data);
    } else {
      console.log('Received notification request');
    }

    // Only Teams sends an id (see preload's Teams notification bridge); the
    // click is reported back to the webContents that raised the notification.
    const id = data && typeof data.id === 'string' ? data.id : null;
    const sender = event.sender;
    const onClick = id
      ? () => {
        if (!sender.isDestroyed()) sender.send('notification-clicked', id);
      }
      : null;

    showAppNotification(data.title, data.body, onClick);
  });

  console.log('Notification event loaded!');

  return {showAppNotification};
}

module.exports = {setupNotifications};