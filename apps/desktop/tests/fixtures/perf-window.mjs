import { app, BrowserWindow } from "electron";

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await window.loadURL("about:blank");
}).catch(error => {
  console.error(error);
  app.exit(1);
});
