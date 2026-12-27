import { releaseExe, verifyRestart } from './desktop-checks/launch.mjs';
import { checkSync, reopenSync } from './desktop-checks/sync.mjs';
import { checkGfl1, reopenGfl1 } from './desktop-checks/gfl1.mjs';
import { checkPjsk, reopenPjsk } from './desktop-checks/pjsk.mjs';

import { installBa, reopenBa } from './desktop-checks/ba.mjs';

console.log('Testing packaged app', releaseExe);
await verifyRestart({
  executablePath: releaseExe,
  async online(page) {
    const sync = await checkSync(page);
    console.log('Startup and retry passed', sync.startup, sync.manual);
    // Direct reader navigations should not start another catalog update.
    await page
      .getByRole('checkbox', { name: 'Sync story catalog on startup' })
      .uncheck();
    const ba = await installBa(page, 'ba-jp-10000010');
    console.log('BA release sample installed', ba);
    const gfl1 = await checkGfl1(page);
    console.log('GFL1 event installed', gfl1.ids.length);
    const pjsk = await checkPjsk(page);
    console.log('Project SEKAI installed', pjsk);
    return { sync, ba, gfl1, pjsk };
  },
  async offline(page, { sync, ba, gfl1, pjsk }) {
    return {
      sync: await reopenSync(page, sync),
      ba: await reopenBa(page, ba),
      gfl1: await reopenGfl1(page, gfl1),
      pjsk: await reopenPjsk(page, pjsk),
    };
  },
});
