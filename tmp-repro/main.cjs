const { app, safeStorage } = require("electron");
const fs = require("node:fs");
const [mode, dir] = process.env.RACE.split(" ");
app.setPath("userData", dir);
app.whenReady().then(() => {
  const file = dir + "/auth.enc";
  try {
    if (mode === "write") fs.writeFileSync(file, safeStorage.encryptString("tokens"));
    else console.log("RACE", safeStorage.getSelectedStorageBackend(), safeStorage.decryptString(fs.readFileSync(file)) === "tokens" ? "readable" : "garbled");
  } catch (error) { console.log("RACE", safeStorage.getSelectedStorageBackend(), "unreadable:", error.message); }
  app.quit();
});
