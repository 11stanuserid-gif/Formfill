// Engine end-to-end test against the local test form.
// Usage: node engine/test-run.js
// Proves: field detection + fill, test-captcha tick, OTP pause/resume (OTP 123456), result capture + screenshot.
const path = require('path');
const { runFillJob } = require('./index');

(async () => {
  const form = {
    name: 'Test Scholarship Form',
    form_url: 'file://' + path.join(__dirname, '..', 'test-form.html'),
    otp_url: '',
  };
  const nameRecord = { first_name: 'Aarav', last_name: 'Sharma', full_name: 'Aarav Sharma', gender: 'M' };
  console.log('--- engine test-run ---');
  const res = await runFillJob({
    form,
    nameRecord,
    email: 'aarav.sharma1234@mail.example.com',
    phone: '9876543210',
    otpProvider: async () => {
      console.log('[test] OTP requested — returning 123456');
      return '123456';
    },
    onProgress: (m) => console.log('[engine]', m),
  });
  console.log('--- result ---');
  console.log(JSON.stringify({ success: res.success, reason: res.reason || null, screenshotPath: res.screenshotPath, fieldsFilled: res.fieldsFilled }, null, 2));
  console.log('--- result text ---');
  console.log((res.resultText || '').slice(0, 600));
  if (!res.success) { console.error('TEST FAILED'); process.exit(1); }
  if (!/FF-2026-884210/.test(res.resultText || '')) { console.error('TEST FAILED: confirmation number not in result text'); process.exit(1); }
  console.log('TEST PASSED');
})();
