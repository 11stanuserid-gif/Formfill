// One-off diagnostic: run the engine against the REAL Gold Drop form with a
// DUMMY phone (9876543210 — receives no SMS, no real user affected) to learn:
//  1. does the submit POST to an /api/ URL and return 200 + userKey?
//  2. does an OTP screen (inputs / Verify OTP) appear after submit?
//  3. what verify endpoint is called when a (dummy) OTP is entered?
// Usage: node engine/diag-otp.js   (loads .env for the proxy chain)
require('dotenv').config();
const { runFillJob } = require('./index');

(async () => {
  const form = {
    name: 'Gold Drop (diag)',
    form_url: 'https://golddropgolddhamaka.com/register',
    otp_request_url: null,
    otp_verify_url: null,
  };
  const nameRecord = { first_name: 'Aarav', last_name: 'Sharma', full_name: 'Aarav Sharma', gender: 'M' };
  console.log('--- diag-otp: dummy phone 9876543210, dummy OTP 123456 ---');
  const res = await runFillJob({
    form,
    nameRecord,
    email: 'aarav.sharma1234@mail.example.com',
    phone: '9876543210',
    debugNet: true,
    otpProvider: async () => {
      console.log('[diag] OTP requested by engine — returning dummy 123456');
      return '123456';
    },
    onProgress: (m) => console.log('[engine]', m),
  });
  console.log('--- result ---');
  console.log(JSON.stringify({ success: res.success, reason: res.reason || null, apiUserKey: res.apiUserKey || null, fieldsFilled: res.fieldsFilled, screenshotPath: res.screenshotPath }, null, 2));
  console.log('--- result text (first 800) ---');
  console.log((res.resultText || '').slice(0, 800));
})().catch((e) => { console.error('DIAG ERROR', e); process.exit(1); });
