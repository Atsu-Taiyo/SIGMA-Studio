import { app, BrowserWindow } from "electron";

app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
if (process.platform === "darwin") {
  app.setActivationPolicy?.("accessory");
  app.dock?.hide();
}

app.whenReady().then(async () => {
  if (process.platform === "darwin") app.dock?.hide();
  const window = new BrowserWindow({
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: { backgroundThrottling: false },
  });
  await window.loadURL("about:blank");
}).catch(error => {
  console.error(error);
  app.exit(1);
});
