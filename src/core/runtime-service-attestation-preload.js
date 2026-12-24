'use strict';

// Loaded before a registered service entry point. The process probe later
// confirms that this attestation still belongs to the live PID/start time.
const path = require('node:path');
require('./runtime-observer-ownership.js').installCapture();
const runtimeServices = require('./runtime-services.js');
const { DATA_ROOT } = require('./paths.js');
const { recordReady } = require('./runtime-service-attestation.js');

const entry = process.argv[1];
if (typeof entry === 'string') {
  const normalized = path.resolve(entry).toLowerCase();
  const service = runtimeServices.SERVICES.find(row =>
    path.resolve(__dirname, '..', '..', row.source).toLowerCase() === normalized);
  if (service) recordReady(DATA_ROOT, service.id, entry);
}
