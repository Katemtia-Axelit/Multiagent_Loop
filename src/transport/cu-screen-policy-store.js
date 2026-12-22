'use strict';

/**
 * Atomic local persistence for the user's CU focus preference.
 * This is a user-intent file, not a task or dispatch ledger.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const policy = require('../core/cu-screen-policy.js');

const SOURCE = 'electron-control-window';

function failClosed(status) {
  return {
    schemaVersion: policy.SCHEMA_VERSION,
    status,
    mode: null,
    effectiveMode: 'never',
    revision: 0,
    updatedAt: null,
    source: null
  };
}

function validateRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort();
  const expected = ['mode', 'revision', 'schemaVersion', 'source', 'updatedAt'].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) return false;
  return value.schemaVersion === policy.SCHEMA_VERSION &&
    policy.MODES.includes(value.mode) &&
    Number.isSafeInteger(value.revision) && value.revision > 0 &&
    typeof value.updatedAt === 'string' && !Number.isNaN(Date.parse(value.updatedAt)) &&
    value.updatedAt.endsWith('Z') && value.source === SOURCE;
}

function publicRecord(record) {
  return {
    schemaVersion: policy.SCHEMA_VERSION,
    status: 'READY',
    mode: record.mode,
    effectiveMode: record.mode,
    revision: record.revision,
    updatedAt: record.updatedAt,
    source: record.source
  };
}

function createStore(options = {}) {
  const dataRoot = options.dataRoot || DATA_ROOT;
  const clock = options.now || (() => new Date());
  const directory = path.join(dataRoot, 'preferences');
  const filePath = path.join(directory, 'cu-screen-policy.json');
  const lockPath = filePath + '.lock';

  function read() {
    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      if (error && error.code === 'ENOENT') return failClosed('UNSET');
      return failClosed('READ_ERROR');
    }
    let record;
    try {
      record = JSON.parse(text);
    } catch {
      return failClosed('INVALID');
    }
    if (!validateRecord(record)) return failClosed('INVALID');
    return publicRecord(record);
  }

  function set(request) {
    if (!request || typeof request !== 'object' || Array.isArray(request) ||
        Object.keys(request).sort().join(',') !== 'expectedRevision,mode' ||
        !policy.MODES.includes(request.mode) ||
        !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0) {
      return { status: 'INVALID_REQUEST' };
    }

    let lockFd;
    let tempPath;
    try {
      fs.mkdirSync(directory, { recursive: true });
      try {
        lockFd = fs.openSync(lockPath, 'wx', 0o600);
      } catch (error) {
        if (error && error.code === 'EEXIST') return { status: 'WRITE_IN_PROGRESS' };
        throw error;
      }

      const current = read();
      if (current.status === 'INVALID' || current.status === 'READ_ERROR') {
        return { status: 'INVALID_RECORD' };
      }
      if (current.revision !== request.expectedRevision) {
        return { status: 'REVISION_CONFLICT', preference: current };
      }

      const record = {
        schemaVersion: policy.SCHEMA_VERSION,
        revision: current.revision + 1,
        mode: request.mode,
        updatedAt: clock().toISOString(),
        source: SOURCE
      };
      const json = JSON.stringify(record) + '\n';
      tempPath = path.join(directory, '.cu-screen-policy.' + process.pid + '.' + crypto.randomUUID() + '.tmp');
      const fd = fs.openSync(tempPath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, json, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tempPath, filePath);
      tempPath = null;
      return { status: 'SAVED', preference: publicRecord(record) };
    } catch (error) {
      if (tempPath) {
        try { fs.unlinkSync(tempPath); } catch { /* leave the previous record authoritative */ }
      }
      return {
        status: 'STORAGE_ERROR',
        errorCode: typeof error?.code === 'string' ? error.code : 'WRITE_FAILED'
      };
    } finally {
      if (lockFd !== undefined) {
        try { fs.closeSync(lockFd); } catch { /* the OS releases a closed process handle */ }
        try { fs.unlinkSync(lockPath); } catch { /* the next write remains fail-closed */ }
      }
    }
  }

  return { filePath, read, set };
}

module.exports = { createStore };
