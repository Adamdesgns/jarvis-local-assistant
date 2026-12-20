const test = require('node:test');
const assert = require('node:assert/strict');
const { Clock, parseOffset, windowsOffset, offsetIn, offsetText, zoneFor } = require('../core/clock');
const { DEFAULT_SETTINGS } = require('../core/defaults');

// A tester in British Columbia had JARVIS an hour behind while Windows and
// Python had the right time: Electron's own time zone rules were older than
// the change BC made. Windows' offset wins; a typed one beats both.

test('a typed offset is read the ways people write it', () => {
  for (const [typed, minutes] of [
    ['-7', -420], ['UTC-7', -420], ['GMT -07:00', -420], ['utc+0', 0], ['+5:30', 330], ['-0330', -210], ['5', 300], ['+14', 840], ['-12', -720]
  ]) assert.equal(parseOffset(typed), minutes, typed);
});

test('blank means automatic, and nonsense is not an offset', () => {
  for (const typed of ['', '   ', null, undefined, 'pacific', '-7:61', '+5:20', '-15', '+99', '7 hours']) assert.equal(parseOffset(typed), null, String(typed));
  assert.equal(DEFAULT_SETTINGS.clockUtcOffset, '', 'automatic unless he types one');
});

test('Windows offset comes from ActiveTimeBias, daylight time included', () => {
  const reg = (hex) => () => `\r\nHKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\TimeZoneInformation\r\n    ActiveTimeBias    REG_DWORD    0x${hex}\r\n`;
  assert.equal(windowsOffset({ platform: 'win32', run: reg('168') }), -360, 'Central: 360 minutes behind');
  assert.equal(windowsOffset({ platform: 'win32', run: reg('1a4') }), -420, 'BC on UTC-7');
  assert.equal(windowsOffset({ platform: 'win32', run: reg('fffffe20') }), 480, 'east of UTC is stored as a negative bias');
  assert.equal(windowsOffset({ platform: 'win32', run: reg('0') }), 0);
  assert.equal(windowsOffset({ platform: 'win32', run: () => { throw new Error('no reg'); } }), null);
  assert.equal(windowsOffset({ platform: 'win32', run: () => 'nothing useful' }), null);
  assert.equal(windowsOffset({ platform: 'linux', run: reg('168') }), null);
});

test('offset names', () => {
  assert.equal(offsetText(-420), '-07:00');
  assert.equal(offsetText(330), '+05:30');
  assert.equal(zoneFor(-210), 'GMT-03:30');
  assert.equal(offsetIn('GMT-07:00'), -420);
  assert.equal(offsetIn('UTC'), 0);
  assert.equal(offsetIn('Not/AZone'), null);
});

const clockWith = (windows) => {
  const env = {};
  const clock = new Clock({ env, readWindows: () => windows });
  return { clock, env, own: offsetIn(clock.homeZone) };
};

test('Windows agreeing with the built-in rules changes nothing', () => {
  const { clock, own } = clockWith(null);
  const same = new Clock({ env: {}, readWindows: () => own });
  assert.deepEqual(same.pick({}), { zone: same.homeZone, reason: 'system', minutes: own });
  assert.equal(clock.pick({}).reason, 'system', 'no Windows answer: the built-in rules');
});

test('Windows disagreeing wins, and the zone does not stay in what child programs inherit', () => {
  const { clock, env, own } = clockWith(null);
  const off = new Clock({ env, readWindows: () => own - 60 });
  const picked = off.apply({});
  assert.deepEqual(picked, { zone: zoneFor(own - 60), reason: 'windows', minutes: own - 60 });
  assert.equal(off.zone, zoneFor(own - 60));
  assert.equal('TZ' in env, false, 'Python on Windows reads "GMT-07:00" backwards');
  assert.match(off.describe(), /time Windows shows/);
  assert.equal(clock.reason, 'system');
});

test('a typed offset beats Windows, and clearing it goes back to automatic', () => {
  const { own } = clockWith(null);
  const env = {};
  const clock = new Clock({ env, readWindows: () => own });
  assert.equal(clock.apply({ clockUtcOffset: '-7' }).zone, 'GMT-07:00');
  assert.match(clock.describe(), /offset you typed \(UTC-07:00\)/);
  assert.equal(clock.apply({ clockUtcOffset: '' }).zone, clock.homeZone);
  assert.equal(clock.reason, 'system');
  assert.equal('TZ' in env, false);
});

test('a typed offset that makes no sense is ignored, not half-used', () => {
  const { own } = clockWith(null);
  const clock = new Clock({ env: {}, readWindows: () => own });
  assert.equal(clock.pick({ clockUtcOffset: 'pacific' }).reason, 'system');
});

test('the Settings check gives the same answers as the clock', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', 'renderer.js'), 'utf8');
  const body = source.slice(source.indexOf('function clockOffsetMinutes'), source.indexOf('\n}\n', source.indexOf('function clockOffsetMinutes')) + 2);
  const settingsCheck = new Function(`${body}; return clockOffsetMinutes;`)();
  for (const typed of ['-7', 'UTC-7', '+5:30', '-0330', 'gmt+0', '99', '+14:45', '-14:30', '+14', '-12', 'pacific', '7 hours', '-7:20', '', '15']) {
    assert.equal(settingsCheck(typed), parseOffset(typed), typed);
  }
});

test('the rechecks while he runs ask Windows without holding up the app', async () => {
  const { own } = clockWith(null);
  let blocking = 0;
  const clock = new Clock({ env: {}, readWindows: () => { blocking += 1; return own; }, readWindowsLater: async () => own - 60 });
  assert.equal((await clock.refresh({})).reason, 'windows');
  assert.equal((await clock.refresh({ clockUtcOffset: '+2' })).zone, 'GMT+02:00');
  assert.equal(blocking, 0);
});
