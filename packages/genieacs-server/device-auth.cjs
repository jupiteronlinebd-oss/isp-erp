"use strict";

// Copied to /opt/jupiter/ext/device-auth.js in the isolated ACS image. GenieACS
// invokes exported extension functions with (args, callback).
const fs = require("node:fs");

const DEFAULT_PATH = "/run/jupiter/enrollments.json";
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DEVICES = 10000;
const PASSWORD = /^[A-Za-z0-9_-]{32,128}$/;
const DEVICE_ID = /^(?:[A-Za-z0-9._~-]|%[0-9A-Fa-f]{2})+$/;

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function validId(value) {
  return typeof value === "string" && value.length >= 1 && value.length <= 512
    && DEVICE_ID.test(value);
}

function validateEnrollments(value) {
  if (!plainObject(value) || Object.keys(value).sort().join(",") !== "devices,schema"
      || value.schema !== 1 || !plainObject(value.devices)) {
    throw new Error("invalid_enrollment_schema");
  }
  const ids = Object.keys(value.devices);
  if (ids.length > MAX_DEVICES) throw new Error("enrollment_limit_exceeded");
  for (const id of ids) {
    const entry = value.devices[id];
    if (!validId(id) || !plainObject(entry) || Object.keys(entry).join(",") !== "password"
        || typeof entry.password !== "string" || !PASSWORD.test(entry.password)) {
      throw new Error("invalid_enrollment_record");
    }
  }
  return value;
}

function readBoundedFile(filename, maxBytes) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error("invalid_protected_file");
    const data = Buffer.alloc(Math.min(stat.size + 1, maxBytes + 1));
    let used = 0;
    while (used < data.length) {
      const n = fs.readSync(fd, data, used, data.length - used, null);
      if (!n) break;
      used += n;
    }
    if (used > stat.size || used > maxBytes || used !== stat.size) {
      throw new Error("protected_file_changed");
    }
    return data.subarray(0, used);
  } finally {
    fs.closeSync(fd);
  }
}

function readEnrollments(filename = process.env.JUPITER_ACS_ENROLLMENTS_FILE || DEFAULT_PATH) {
  // No process-level credential cache: each authentication observes a completed
  // atomic replacement of the mounted directory's file, including revocations.
  return validateEnrollments(JSON.parse(readBoundedFile(filename, MAX_BYTES).toString("utf8")));
}

function makeGetPassword(read = readEnrollments) {
  return function getPassword(args, callback) {
    let password = null;
    try {
      if (Array.isArray(args) && args.length === 1 && validId(args[0])) {
        const document = read();
        if (Object.hasOwn(document.devices, args[0])) password = document.devices[args[0]].password;
      }
    } catch {
      // Missing, malformed, oversized, unreadable, or revoked state denies the
      // request. Never pass credential-bearing file/parser errors to ACS logs.
    }
    callback(null, password);
  };
}

module.exports = {
  getPassword: makeGetPassword(),
  makeGetPassword,
  readBoundedFile,
  readEnrollments,
  validateEnrollments,
  validId,
  MAX_BYTES,
  MAX_DEVICES,
};
