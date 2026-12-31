'use strict';
// Explicit root only. Authorization must be obtained outside this CLI.
const path = require('node:path');
const fs = require('node:fs');
const recovery = require('./runtime-disaster-recovery.js');
function main(args) {
  const [action, root, maintenanceId, authorizationReference, expectedSha, confirmation] = args;
  if (!root || !path.isAbsolute(root) || !fs.statSync(root).isDirectory())
    throw Error('DISASTER_HANDOVER_ABSOLUTE_ROOT_REQUIRED');
  if (action === 'inspect' && args.length === 4)
    return recovery.observe(root, maintenanceId, authorizationReference);
  const options = { maintenanceId, authorizationReference, expectedSha, confirmation };
  if (action === 'prepare' && args.length === 6) return recovery.prepare(root, options);
  if (action === 'seal' && args.length === 6) return recovery.seal(root, options);
  if (action === 'rollback' && args.length === 4)
    return recovery.rollback(root, { maintenanceId, confirmation: authorizationReference });
  if (action === 'request-stop' && args.length === 8) {
    const [, , , , serviceId, instanceId, rollbackRoot, confirmation] = args;
    return recovery.requestCooperativeStop(root, { maintenanceId, authorizationReference,
      serviceId, instanceId, rollbackRoot, confirmation });
  }
  throw Error('USAGE: inspect ROOT ID AUTH | prepare|seal ROOT ID AUTH SHA CONFIRM | rollback ROOT ID CONFIRM');
}
if (require.main === module) {
  try { process.stdout.write(JSON.stringify(main(process.argv.slice(2)), null, 2) + '\n'); }
  catch (e) { process.stderr.write(String(e.message).slice(0, 200) + '\n'); process.exitCode = 1; }
}
module.exports = { main };
