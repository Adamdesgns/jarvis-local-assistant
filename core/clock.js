// The clock JARVIS tells time by.
//
// Electron carries its own copy of the world's time zone rules, and that copy
// can be older than a change a place made (a tester in British Columbia saw
// JARVIS an hour behind while Windows and Python had it right). Windows keeps
// its own rules up to date, so the offset Windows is using right now wins.
// A typed offset in Settings beats both, for the case where Windows is wrong too.
//
// How it is applied: setting process.env.TZ makes Node and Chromium switch
// zones on the spot, and the windows opened after that follow along. It is
// taken back out of process.env straight away, because every program JARVIS
// starts gets a copy of it, and Python on Windows reads "GMT-07:00" backwards
// (seven hours ahead, not behind). Taking it out does not switch the zone back.
// Windows that are already open keep the zone they started with, so a change
// reaches the screen at the next start; answers get it at once.

const { execFileSync, execFile } = require('node:child_process');

const MOST_MINUTES = 14 * 60;

// "+05:30" style, as used in zone names like GMT+05:30.
function offsetText(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const whole = Math.abs(minutes);
  return `${sign}${String(Math.floor(whole / 60)).padStart(2, '0')}:${String(whole % 60).padStart(2, '0')}`;
}

const zoneFor = (minutes) => `GMT${offsetText(minutes)}`;

// What he typed in Settings, as minutes east of UTC. Blank means automatic.
// Takes "-7", "UTC-7", "GMT -07:00", "+5:30", "-0330". Null for blank or
// anything that isn't an offset a place on Earth uses.
function parseOffset(typed) {
  const text = String(typed ?? '').trim().replace(/^(?:utc|gmt)\s*/i, '');
  if (!text) return null;
  const match = text.match(/^([+-]?)\s*(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3] || 0);
  if (minutes >= 60 || (minutes && minutes % 15)) return null;
  const total = (hours * 60 + minutes) * (match[1] === '-' ? -1 : 1);
  return Math.abs(total) <= MOST_MINUTES ? total : null;
}

// The offset Windows is using right now, in minutes east of UTC, or null.
// ActiveTimeBias is minutes to ADD to local time to get UTC, daylight time
// included, stored as an unsigned 32-bit number.
const REG_ARGS = ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\TimeZoneInformation', '/v', 'ActiveTimeBias'];
const REG_OPTIONS = { timeout: 3000, windowsHide: true, encoding: 'utf8' };

function biasToOffset(output) {
  const match = String(output || '').match(/ActiveTimeBias\s+REG_DWORD\s+0x([0-9a-f]+)/i);
  if (!match) return null;
  const bias = parseInt(match[1], 16) | 0;
  return Math.abs(bias) <= MOST_MINUTES ? 0 - bias || 0 : null;
}

// Blocks: only for startup, where the zone must be set before any window opens.
function windowsOffset({ platform = process.platform, run = execFileSync } = {}) {
  if (platform !== 'win32') return null;
  try { return biasToOffset(run('reg', REG_ARGS, REG_OPTIONS)); } catch { return null; }
}

// For the rechecks while he runs: doesn't hold up the app.
function windowsOffsetLater({ platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    try { run('reg', REG_ARGS, REG_OPTIONS, (error, output) => resolve(error ? null : biasToOffset(output))); } catch { resolve(null); }
  });
}

// The offset a named zone has at a moment, by Electron's own rules.
function offsetIn(zone, when = new Date()) {
  // Our own fixed zones ("GMT-07:00") say their offset; Intl won't take them by name.
  const fixed = String(zone || '').match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (fixed) return (Number(fixed[2]) * 60 + Number(fixed[3])) * (fixed[1] === '-' ? -1 : 1);
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(when);
    const name = parts.find((part) => part.type === 'timeZoneName')?.value || '';
    if (name === 'GMT') return 0;
    const match = name.match(/GMT([+-])(\d{2}):(\d{2})/);
    return match ? (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '-' ? -1 : 1) : null;
  } catch {
    return null;
  }
}

class Clock {
  constructor({ env = process.env, readWindows = windowsOffset, readWindowsLater = windowsOffsetLater, now = () => new Date() } = {}) {
    this.env = env;
    this.readWindows = readWindows;
    this.readWindowsLater = readWindowsLater;
    this.now = now;
    // The zone this PC started in, before anything here changed it.
    this.homeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.zone = this.homeZone;
    this.reason = 'system';
  }

  // Which zone to use, and why: 'typed', 'windows' or 'system'.
  // windows: Windows' offset if already read; read now if not given.
  pick(settings = {}, windows) {
    const typed = parseOffset(settings.clockUtcOffset);
    if (typed !== null) return { zone: zoneFor(typed), reason: 'typed', minutes: typed };
    if (windows === undefined) windows = this.readWindows();
    const own = offsetIn(this.homeZone, this.now());
    if (windows !== null && own !== null && windows !== own) return { zone: zoneFor(windows), reason: 'windows', minutes: windows };
    return { zone: this.homeZone, reason: 'system', minutes: own };
  }

  apply(settings = {}, windows) {
    const picked = this.pick(settings, windows);
    if (picked.zone !== this.zone) {
      this.env.TZ = picked.zone;
      delete this.env.TZ;
      this.zone = picked.zone;
    }
    this.reason = picked.reason;
    return picked;
  }

  // The same, without holding up the app while Windows is asked.
  async refresh(settings = {}) {
    const typed = parseOffset(settings.clockUtcOffset) !== null;
    return this.apply(settings, typed ? null : await this.readWindowsLater());
  }

  // For Settings: what the clock is doing, in a few words.
  describe() {
    const minutes = offsetIn(this.zone, this.now());
    const offset = minutes === null ? '' : ` (UTC${offsetText(minutes)})`;
    if (this.reason === 'typed') return `Using the offset you typed${offset}.`;
    if (this.reason === 'windows') return `Using the time Windows shows${offset}. JARVIS's own time zone rules were out of date.`;
    return `Using this PC's time zone${offset}.`;
  }
}

module.exports = { Clock, parseOffset, windowsOffset, windowsOffsetLater, offsetIn, offsetText, zoneFor };
