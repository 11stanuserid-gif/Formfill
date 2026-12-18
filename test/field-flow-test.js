// Field pehchan + flow guard test (2026-12-18): signup page par
// email + number ho aur bot username mang raha tha; number dene par
// Form Fill flow active ho jata tha. Mock page email+number wala —
// kisi asli site ko nahi dekha gaya.
// Chalao: node test/field-flow-test.js
const { classifyField, fieldKindUnclear, promptFor } = require('../src/create-detect');
const httpForm = require('../src/http-form');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; process.stdout.write(`  ✅ ${name}\n`); }
  else { fail++; process.stdout.write(`  ❌ ${name}${extra ? ' — ' + extra : ''}\n`); }
}
const F = (o) => ({ tag: 'input', type: 'text', name: '', id: '', placeholder: '', label: '', autocomplete: '', inputmode: '', maxlength: '', ...o });

// --- Asli gadbad: label Email/Number, name username ---
check('label Email + name username = email',
  classifyField(F({ name: 'username', label: 'Email' })) === 'email');
check('label Mobile Number + name username = mobile',
  classifyField(F({ name: 'username', label: 'Mobile Number' })) === 'mobile');
check('placeholder Number + name username = mobile',
  classifyField(F({ name: 'username', placeholder: 'Enter your number' })) === 'mobile');
check('placeholder Email or mobile number = email_or_mobile',
  classifyField(F({ name: 'username', placeholder: 'Email or mobile number' })) === 'email_or_mobile');
check('label Email Address + name user_id = email',
  classifyField(F({ name: 'user_id', label: 'Email Address' })) === 'email');

// --- Type sabse pakka ---
check('type email + label Username = email',
  classifyField(F({ type: 'email', label: 'Username' })) === 'email');
check('type tel + name username = mobile',
  classifyField(F({ type: 'tel', name: 'username' })) === 'mobile');
check('type password = password',
  classifyField(F({ type: 'password', label: 'Email' })) === 'password');

// --- Username tabhi jab sach me username ho ---
check('label Username = username',
  classifyField(F({ name: 'username', label: 'Username' })) === 'username');
check('name username, label khali = username',
  classifyField(F({ name: 'username' })) === 'username');
check('placeholder Choose a username = username',
  classifyField(F({ name: 'handle', placeholder: 'Choose a username' })) === 'username');

// --- name/id/autocomplete se pehchan ---
check('name mobile_no = mobile', classifyField(F({ name: 'mobile_no' })) === 'mobile');
check('name number = mobile', classifyField(F({ name: 'number' })) === 'mobile');
check('name userEmail = email', classifyField(F({ name: 'userEmail' })) === 'email');
check('name contact = mobile', classifyField(F({ name: 'contact' })) === 'mobile');
check('autocomplete tel = mobile', classifyField(F({ name: 'f1', autocomplete: 'tel' })) === 'mobile');
check('autocomplete username = username', classifyField(F({ name: 'f1', autocomplete: 'username' })) === 'username');
check('inputmode tel = mobile', classifyField(F({ name: 'f1', inputmode: 'tel' })) === 'mobile');
check('numeric + maxlength 10 = mobile',
  classifyField(F({ name: 'f1', inputmode: 'numeric', maxlength: '10' })) === 'mobile');
check('label OTP = otp', classifyField(F({ name: 'code', label: 'OTP' })) === 'otp');
check('label Full Name = name', classifyField(F({ name: 'fullname', label: 'Full Name' })) === 'name');

// --- Prompt sahi mange ---
check('mobile prompt number mangta hai', /mobile number/.test(promptFor({ kind: 'mobile' })));
check('email_or_mobile prompt dono mangta hai',
  /email ya 10-digit/.test(promptFor({ kind: 'email_or_mobile' })));

// --- Saaf na ho to setup me prakar chunwao ---
check('bina label generic field unclear',
  fieldKindUnclear({ kind: 'text', label: '', placeholder: '', name: 'field1' }) === true);
check('label wala text field unclear nahi',
  fieldKindUnclear({ kind: 'text', label: 'City', placeholder: '', name: 'city' }) === false);
check('email field unclear nahi',
  fieldKindUnclear({ kind: 'email', label: '', placeholder: '', name: 'field1' }) === false);

// --- Mock page: email + number (name username wala jaal) ---
const parsed = httpForm.parsePage(`<html><body>
  <form method="post" action="/register">
    <label>Email <input type="text" name="username" placeholder="Email"></label>
    <label>Mobile Number <input type="text" name="username2" placeholder="Number"></label>
    <label>Password <input type="password" name="password"></label>
    <button type="submit">Sign up</button>
  </form></body></html>`, 'https://example.com/signup');
const kinds = (parsed.form ? parsed.form.fields : []).map((f) => classifyField(f));
check('mock email+number page: kinds email,mobile,password',
  kinds.join(',') === 'email,mobile,password', kinds.join(','));
check('mock page par username kahin nahi', !kinds.includes('username'));

// --- Flow guard maujood hai ---
const fs = require('fs');
const path = require('path');
const createSrc = fs.readFileSync(path.join(__dirname, '..', 'bot', 'create.js'), 'utf8');
const indexSrc = fs.readFileSync(path.join(__dirname, '..', 'bot', 'index.js'), 'utf8');
check('create handler flow ke dauran text Form Fill ko nahi deta',
  /isCreateFlowActive\(ctx\.from\.id\)/.test(createSrc));
check('index handler flow ke dauran number rokta hai',
  /isCreateFlowActive\(ctx\.from\.id\)/.test(indexSrc));
check('waiter prompt se pehle lagta hai',
  createSrc.indexOf('waiters.set(ctx.from.id') < createSrc.indexOf('await ctx.reply(prompt);'));

process.stdout.write(`\nfield-flow: ${pass} pass, ${fail} fail\n`);
process.exit(fail ? 1 : 0);
