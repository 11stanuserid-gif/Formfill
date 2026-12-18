// Zyada-button page test (2026-12-18): nav/menu/footer/link bhi button
// ban kar 11 options ja rahe the, setup fail. Ab sirf form/submit wale
// seemit (<=5), ek saaf ho to khud chun lo.
const { rankButtons, autoPickButton, pickButton } = require('../src/create-detect');
let pass=0, fail=0;
const check=(n,c)=>{ c?pass++:fail++; console.log(`  ${c?'✅':'❌'} ${n}`); };
// Mock: 11 button — nav 4, footer 3, menu 1, form submit 1, form link 1, icon 1
const btns=[
 {idx:0,text:'Home',tag:'a',zone:'nav'},{idx:1,text:'Features',tag:'a',zone:'nav'},
 {idx:2,text:'Pricing',tag:'a',zone:'nav'},{idx:3,text:'Log in',tag:'a',zone:'header'},
 {idx:4,text:'Privacy',tag:'a',zone:'footer'},{idx:5,text:'Terms',tag:'a',zone:'footer'},
 {idx:6,text:'Contact',tag:'a',zone:'footer'},{idx:7,text:'Menu item',tag:'div',role:'menuitem',zone:'page'},
 {idx:8,text:'(icon button)',tag:'button',zone:'page'},
 {idx:9,text:'Forgot password',tag:'a',zone:'form',inForm:true},
 {idx:10,text:'Continue',tag:'button',type:'submit',zone:'form',inForm:true},
];
const ranked=rankButtons(btns);
check('options seemit <=5', ranked.length<=5, ranked.length);
check('nav/footer/menu/icon bahar', ranked.every(b=>!['nav','footer','header'].includes(b.zone)&&b.role!=='menuitem'));
check('sirf form wala bacha', ranked.length===1 && ranked[0].idx===10);
check('ek saaf button khud chuna', autoPickButton(btns)?.idx===10);
check('pickButton wahi', pickButton(btns)?.idx===10);
// Do form button takkar ke: sawaal banta hai, auto nahi
const two=[{idx:0,text:'Continue',tag:'button',type:'submit',zone:'form',inForm:true},
 {idx:1,text:'Verify',tag:'button',type:'submit',zone:'form',inForm:true},
 {idx:2,text:'Home',tag:'a',zone:'nav'}];
check('takkar par auto nahi, options 2', !autoPickButton(two) && rankButtons(two).length===2);
// Sirf nav page: koi option nahi (galat click se fail nahi hoga)
check('sirf nav par option khali', rankButtons(btns.slice(0,8)).length===0);
console.log(`\nbutton-options: ${pass}/${pass+fail} PASS`);
process.exit(fail?1:0);
