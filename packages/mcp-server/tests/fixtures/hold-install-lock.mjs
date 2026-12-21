import { acquireInstallLock } from "../../dist/install-lock.js";
await acquireInstallLock(process.argv[2]);
process.send(process.pid);
setInterval(() => {}, 1000);
