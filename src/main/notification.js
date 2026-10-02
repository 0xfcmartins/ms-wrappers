const {Notification, ipcMain, nativeImage} = require('electron');
const path = require('path');

// Snap/systemd capture stdout into the journal, so logging raw notification
// text (sender, subject, message body) by default would put private mail
// content into logs the user never asked to persist. Only log it when the
// app is explicitly launched with --debug.
const DEBUG = process.argv.includes('--debug');

function setupNotifications(mainWindow, iconPath) {

  function showAppNotification(title, body) {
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

    showAppNotification(data.title, data.body);
  });

  console.log('Notification event loaded!');

  return {showAppNotification};
}

module.exports = {setupNotifications};