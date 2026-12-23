'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
}

function attestationFile(root, serviceId) {
  if (typeof serviceId !== 'string' || !/^[a-z0-9-]{3,80}$/.test(serviceId)) {
    throw Error('RUNTIME_SERVICE_ID_INVALID');
  }
  return path.join(root, 'state', 'runtime-service-attestations', serviceId + '.json');
}

function recordReady(root, serviceId, sourceFile, now = () => new Date()) {
  const source = path.resolve(sourceFile);
  const bytes = fs.readFileSync(source);
  const record = {
    schema_version: 1,
    service_id: serviceId,
    pid: process.pid,
    instance_id: crypto.randomUUID(),
    ready_at: now().toISOString(),
    source_path: source,
    source_sha256: sha256(bytes)
  };
  const file = attestationFile(root, serviceId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  const fd = fs.openSync(temporary, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify(record, null, 2) + '\n', 'utf8');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  try { fs.renameSync(temporary, file); }
  catch (error) { try { fs.unlinkSync(temporary); } catch {} throw error; }
  return record;
}

function read(root, serviceId) {
  const file = attestationFile(root, serviceId);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) {
      return { status: 'INVALID', error_code: 'RUNTIME_SERVICE_ATTESTATION_INVALID' };
    }
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (record?.schema_version !== 1 || record.service_id !== serviceId ||
        !Number.isInteger(record.pid) || !/^[0-9a-f-]{36}$/i.test(record.instance_id || '') ||
        !/^[0-9A-F]{64}$/.test(record.source_sha256 || '') ||
        !path.isAbsolute(record.source_path || '') || !Number.isFinite(Date.parse(record.ready_at || ''))) {
      return { status: 'INVALID', error_code: 'RUNTIME_SERVICE_ATTESTATION_INVALID' };
    }
    return { status: 'READABLE', record };
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'ABSENT' };
    return { status: 'INVALID', error_code: 'RUNTIME_SERVICE_ATTESTATION_INVALID' };
  }
}

function observe(root, service, processRow) {
  const stored = read(root, service.id);
  if (stored.status !== 'READABLE') return { status: stored.status, instance_id: null,
    source_sha256: null, current_source_sha256: null };
  const record = stored.record;
  const fileMatches = path.resolve(record.source_path).toLowerCase() ===
    path.resolve(service.absolute_source || '').toLowerCase();
  let currentHash = null;
  try { if (fileMatches) currentHash = sha256(fs.readFileSync(record.source_path)); } catch {}
  const processMatches = Number.isInteger(processRow?.pid) && record.pid === processRow.pid;
  const startsAt = Date.parse(processRow?.started_at || '');
  const readyAt = Date.parse(record.ready_at);
  const startMatches = Number.isFinite(startsAt) && readyAt >= startsAt - 5000 && readyAt <= startsAt + 10 * 60_000;
  const hashMatches = currentHash !== null && currentHash === record.source_sha256;
  return {
    status: processMatches && startMatches && fileMatches && hashMatches
      ? 'VERIFIED_LOADED_SOURCE_MATCH' : 'UNVERIFIED',
    instance_id: record.instance_id,
    pid: record.pid,
    ready_at: record.ready_at,
    source_sha256: record.source_sha256,
    current_source_sha256: currentHash,
    process_pid_match: processMatches,
    process_start_match: startMatches,
    source_path_match: fileMatches,
    source_hash_match: hashMatches
  };
}

module.exports = { recordReady, read, observe, attestationFile };
