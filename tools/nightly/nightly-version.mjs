// Nightly dates, sequence numbers and versions. Node builtins only.
//
// A nightly is named by the Chicago calendar day it was built on and a sequence number that starts at 1
// each day: version <base>-nightly.<YYYYMMDD> for the first build of the day, <base>-nightly.<YYYYMMDD>.<N>
// after that, and build number <YYYYMMDD>.<N> (Sparkle's sparkle:version) for every build.

export const NIGHTLY_TIME_ZONE = "America/Chicago";

const BASE = /^(\d+)\.(\d+)\.(\d+)$/;
const NIGHTLY = /^(\d+)\.(\d+)\.(\d+)-nightly\.(\d{8})(?:\.([1-9]\d*))?$/;

/** The calendar date in Chicago at `now`, as YYYYMMDD. */
export function chicagoDate(now) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: NIGHTLY_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now)
      .map(({ type, value }) => [type, value])
  );
  return `${parts.year}${parts.month}${parts.day}`;
}

/** 1, or one more than the highest sequence already used by a version of the same date. */
export function nextSequence(date, versions = []) {
  return 1 + Math.max(0, ...versions.map(parseNightlyVersion).filter((used) => used.date === date).map((used) => used.sequence));
}

export function checkBaseVersion(base) {
  if (!BASE.test(base)) throw new Error(`"${base}" is not a version like 1.2.7.`);
  return base;
}

export function checkDate(date) {
  if (!/^\d{8}$/.test(date)) throw new Error(`"${date}" is not a date like 20270102.`);
  return date;
}

export function checkSequence(sequence) {
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error(`"${sequence}" is not a sequence number (1 or more).`);
  return sequence;
}

export function nightlyVersion(base, date, sequence) {
  checkBaseVersion(base);
  checkDate(date);
  checkSequence(sequence);
  return sequence === 1 ? `${base}-nightly.${date}` : `${base}-nightly.${date}.${sequence}`;
}

export function buildNumber(date, sequence) {
  checkDate(date);
  checkSequence(sequence);
  return `${date}.${sequence}`;
}

/** The parts of a nightly version; throws for anything else. */
export function parseNightlyVersion(version) {
  const match = NIGHTLY.exec(version ?? "");
  if (!match) throw new Error(`"${version}" is not a nightly version like 1.2.7-nightly.20270102.`);
  const [, major, minor, patch, date, sequence] = match;
  return { base: `${major}.${minor}.${patch}`, release: [Number(major), Number(minor), Number(patch)], date, sequence: sequence ? Number(sequence) : 1 };
}

/** Negative, zero or positive as nightly version a is older than, equal to or newer than b. */
export function compareNightlyVersions(a, b) {
  const left = parseNightlyVersion(a);
  const right = parseNightlyVersion(b);
  for (let index = 0; index < 3; index += 1) {
    if (left.release[index] !== right.release[index]) return left.release[index] - right.release[index];
  }
  if (left.date !== right.date) return left.date < right.date ? -1 : 1;
  return left.sequence - right.sequence;
}

/** The base version: the app version, or its next patch when the tag v<app version> exists. */
export function baseVersionFor(appVersion, tagExists) {
  const [, major, minor, patch] = BASE.exec(checkBaseVersion(appVersion));
  return tagExists ? `${major}.${minor}.${Number(patch) + 1}` : appVersion;
}
