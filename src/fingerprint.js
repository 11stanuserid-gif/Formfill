'use strict';
// Asli-user fingerprint (2026-12-17, x.com/muse.ai test):
// wajah pakdi gayi — UA Windows Chrome ka tha lekin sec-ch-ua header
// aur navigator.userAgentData.brands me "HeadlessChrome" ja raha tha,
// plugins=0, pdfViewerEnabled=false, WebGL SwiftShader, screen=viewport.
// Sakht site (x.com 403, muse.ai checking) yahi nishan pakadti hai.
// Ye module har proxy session ke liye EK consistent profile banata hai:
// UA + client hints + platform + screen + WebGL + hardware sab ek dusre
// se match, timezone Asia/Kolkata, locale en-IN (proxy exit India ka hai).
// Captcha khud solve/click kabhi nahi — sirf pehchan asli jaisi.

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

const DESKTOP_SCREENS = [
  { width: 1920, height: 1080 },
  { width: 1536, height: 864 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
  { width: 1600, height: 900 },
];
const DESKTOP_WEBGL = [
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x00009A49) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1650 (0x00001F82) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
  { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)' },
];
const MOBILE_DEVICES = [
  { model: 'Pixel 8', android: '14', viewport: { width: 412, height: 915 }, dsf: 2.625,
    webgl: { vendor: 'Google Inc. (ARM)', renderer: 'ANGLE (ARM, Mali-G715, OpenGL ES 3.2)' } },
  { model: 'Pixel 7', android: '14', viewport: { width: 412, height: 915 }, dsf: 2.625,
    webgl: { vendor: 'Google Inc. (ARM)', renderer: 'ANGLE (ARM, Mali-G710, OpenGL ES 3.2)' } },
  { model: 'SM-S918B', android: '14', viewport: { width: 360, height: 780 }, dsf: 3,
    webgl: { vendor: 'Google Inc. (Qualcomm)', renderer: 'ANGLE (Qualcomm, Adreno (TM) 740, OpenGL ES 3.2)' } },
  { model: 'SM-A546B', android: '14', viewport: { width: 360, height: 780 }, dsf: 2.75,
    webgl: { vendor: 'Google Inc. (ARM)', renderer: 'ANGLE (ARM, Mali-G68, OpenGL ES 3.2)' } },
];

// Ek session = ek profile. major = browser ka asal Chrome major, taaki
// UA, sec-ch-ua aur JS teeno ek hi version bole.
const REGIONS = {
  IN: { locale: 'en-IN', languages: ['en-IN', 'en'], acceptLanguage: 'en-IN,en;q=0.9',
    timezones: ['Asia/Kolkata'],
    geo: () => ({ latitude: 17.385 + (Math.random() - 0.5) * 0.2, longitude: 78.4867 + (Math.random() - 0.5) * 0.2, accuracy: 50 }) },
  // US proxy exit ke saath pehchan bhi US ki: timezone/locale/geolocation
  // IP se mel khaye, warna sakht site mismatch pakadti hai.
  US: { locale: 'en-US', languages: ['en-US', 'en'], acceptLanguage: 'en-US,en;q=0.9',
    timezones: ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles'],
    geo: () => pick([
      { latitude: 40.7128, longitude: -74.006, accuracy: 50 },
      { latitude: 41.8781, longitude: -87.6298, accuracy: 50 },
      { latitude: 39.7392, longitude: -104.9903, accuracy: 50 },
      { latitude: 34.0522, longitude: -118.2437, accuracy: 50 },
      { latitude: 32.7767, longitude: -96.797, accuracy: 50 },
    ]) },
};
function makeProfile(mobile, major, region) {
  const reg = REGIONS[region] || REGIONS.IN;
  const v = String(major || '131').replace(/\D/g, '') || '131';
  const brands = [
    { brand: 'Google Chrome', version: v },
    { brand: 'Chromium', version: v },
    { brand: 'Not-A.Brand', version: '24' },
  ];
  const secChUa = brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
  if (mobile) {
    const d = pick(MOBILE_DEVICES);
    return {
      mobile: true, major: v, brands, secChUa,
      userAgent: `Mozilla/5.0 (Linux; Android ${d.android}; ${d.model}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Mobile Safari/537.36`,
      viewport: d.viewport, screen: d.viewport,
      avail: { width: d.viewport.width, height: d.viewport.height },
      deviceScaleFactor: d.dsf, isMobile: true, hasTouch: true,
      locale: reg.locale, languages: reg.languages, acceptLanguage: reg.acceptLanguage,
      timezoneId: pick(reg.timezones), colorScheme: 'light',
      platform: 'Linux armv8l', uaPlatform: 'Android', model: d.model,
      platformVersion: `${d.android}.0.0`, architecture: '', bitness: '',
      hardwareConcurrency: 8, deviceMemory: 8, maxTouchPoints: 5,
      webgl: d.webgl,
      geolocation: reg.geo(),
    };
  }
  const screen = pick(DESKTOP_SCREENS);
  // Window screen se thoda chhota, taskbar ki jagah availHeight me kam —
  // screen == viewport == outer wala headless nishan na bane.
  const viewport = { width: screen.width, height: screen.height - 40 };
  return {
    mobile: false, major: v, brands, secChUa,
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`,
    viewport, screen,
    avail: { width: screen.width, height: screen.height - 40 },
    deviceScaleFactor: 1, isMobile: false, hasTouch: false,
    locale: reg.locale, languages: reg.languages, acceptLanguage: reg.acceptLanguage,
    timezoneId: pick(reg.timezones), colorScheme: 'light',
    platform: 'Win32', uaPlatform: 'Windows', model: '',
    platformVersion: '15.0.0', architecture: 'x86', bitness: '64',
    hardwareConcurrency: pick([4, 8, 8, 12, 16]), deviceMemory: 8, maxTouchPoints: 0,
    webgl: pick(DESKTOP_WEBGL),
    geolocation: reg.geo(),
  };
}

// Context options (Playwright newContext) profile se.
function contextOptions(p) {
  return {
    viewport: p.viewport,
    screen: p.screen,
    deviceScaleFactor: p.deviceScaleFactor,
    isMobile: p.isMobile,
    hasTouch: p.hasTouch,
    userAgent: p.userAgent,
    locale: p.locale,
    timezoneId: p.timezoneId,
    colorScheme: p.colorScheme,
    serviceWorkers: 'block',
    geolocation: p.geolocation,
    extraHTTPHeaders: {
      'accept-language': p.acceptLanguage || 'en-IN,en;q=0.9',
      'sec-ch-ua': p.secChUa,
      'sec-ch-ua-mobile': p.mobile ? '?1' : '?0',
      'sec-ch-ua-platform': `"${p.uaPlatform}"`,
    },
  };
}

// Proxy API ko bhejne wale headers: jo header browser ne galat banaya
// (HeadlessChrome) use profile wale se badal do, jo gayab hai jod do.
function fixRequestHeaders(headers, p, resourceType) {
  const h = { ...headers };
  const lower = {};
  for (const k of Object.keys(h)) lower[k.toLowerCase()] = k;
  const set = (name, value) => { h[lower[name] || name] = value; };
  if (p) {
    set('user-agent', p.userAgent);
    set('sec-ch-ua', p.secChUa);
    set('sec-ch-ua-mobile', p.mobile ? '?1' : '?0');
    set('sec-ch-ua-platform', `"${p.uaPlatform}"`);
    if (!lower['accept-language']) set('accept-language', p.acceptLanguage || 'en-IN,en;q=0.9');
  }
  if (resourceType === 'document') {
    if (!lower['upgrade-insecure-requests']) set('upgrade-insecure-requests', '1');
    if (!lower.accept) {
      set('accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7');
    }
  }
  return h;
}

// Page ke andar ki pehchan. Init script profile ke saath chalta hai,
// har define try me taaki apni galti site ka JS error na gini jaye.
function initScript(p) {
  return (prof) => {
    const def = (obj, key, val) => {
      try { Object.defineProperty(obj, key, { get: () => val, configurable: true }); } catch (_) {}
    };
    // webdriver: asli Chrome me undefined hota hai.
    def(navigator, 'webdriver', undefined);
    def(navigator, 'languages', prof.languages || ['en-IN', 'en']);
    def(navigator, 'language', prof.locale || 'en-IN');
    def(navigator, 'platform', prof.platform);
    def(navigator, 'hardwareConcurrency', prof.hardwareConcurrency);
    def(navigator, 'deviceMemory', prof.deviceMemory);
    def(navigator, 'maxTouchPoints', prof.maxTouchPoints);
    def(navigator, 'vendor', 'Google Inc.');
    // Plugins: full Chrome me 5 PDF plugin hote hain, headless shell me 0.
    // Full Chromium launch ke baad ye khud sahi aata hai; phir bhi agar
    // 0 ho to asli jaisa bana do.
    try {
      if (!navigator.plugins || navigator.plugins.length === 0) {
        const mkPlugin = (name, desc, filename) => {
          const pl = { name, description: desc, filename, length: 1 };
          pl[0] = { type: 'application/pdf', suffixes: 'pdf', description: desc, enabledPlugin: pl };
          pl.item = () => pl[0];
          pl.namedItem = () => pl[0];
          return pl;
        };
        const names = ['PDF Viewer', 'Chrome PDF Viewer', 'Chromium PDF Viewer',
          'Microsoft Edge PDF Viewer', 'WebKit built-in PDF'];
        const plugins = names.map((n) => mkPlugin(n, 'Portable Document Format', 'internal-pdf-viewer'));
        plugins.item = (i) => plugins[i] || null;
        plugins.namedItem = (n) => plugins.find((x) => x.name === n) || null;
        plugins.refresh = () => {};
        def(navigator, 'plugins', plugins);
        const mimes = [
          { type: 'application/pdf', suffixes: 'pdf', description: 'Portable Document Format', enabledPlugin: plugins[0] },
          { type: 'text/pdf', suffixes: 'pdf', description: 'Portable Document Format', enabledPlugin: plugins[0] },
        ];
        mimes.item = (i) => mimes[i] || null;
        mimes.namedItem = (n) => mimes.find((x) => x.type === n) || null;
        def(navigator, 'mimeTypes', mimes);
      }
      def(navigator, 'pdfViewerEnabled', true);
    } catch (_) {}
    // window.chrome: full Chrome me loadTimes/csi/app hote hain.
    try {
      if (!window.chrome) window.chrome = {};
      if (!window.chrome.runtime) window.chrome.runtime = {};
      if (!window.chrome.loadTimes) {
        window.chrome.loadTimes = () => ({
          commitLoadTime: Date.now() / 1000, connectionInfo: 'h2',
          finishDocumentLoadTime: 0, finishLoadTime: 0,
          firstPaintAfterLoadTime: 0, firstPaintTime: 0,
          navigationType: 'Other', npnNegotiatedProtocol: 'h2',
          requestTime: Date.now() / 1000, startLoadTime: Date.now() / 1000,
          wasAlternateProtocolAvailable: false, wasFetchedViaSpdy: true,
          wasNpnNegotiated: true,
        });
      }
      if (!window.chrome.csi) {
        window.chrome.csi = () => ({ onloadT: Date.now(), pageT: 0, startE: Date.now(), tran: 15 });
      }
      if (!window.chrome.app) {
        window.chrome.app = { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }, RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' } };
      }
    } catch (_) {}
    // userAgentData: HeadlessChrome wala brand kabhi na dikhe.
    try {
      const uaData = {
        brands: prof.brands,
        mobile: prof.mobile,
        platform: prof.uaPlatform,
        getHighEntropyValues: (hints) => {
          const all = {
            architecture: prof.architecture, bitness: prof.bitness,
            brands: prof.brands, fullVersionList: prof.brands.map((b) => ({
              brand: b.brand, version: `${b.version}.0.0.0`,
            })),
            mobile: prof.mobile, model: prof.model,
            platform: prof.uaPlatform, platformVersion: prof.platformVersion,
            uaFullVersion: `${prof.major}.0.0.0`, wow64: false,
          };
          const out = {};
          for (const h of hints || []) if (h in all) out[h] = all[h];
          return Promise.resolve(out);
        },
        toJSON: () => ({ brands: prof.brands, mobile: prof.mobile, platform: prof.uaPlatform }),
      };
      def(navigator, 'userAgentData', uaData);
    } catch (_) {}
    // WebGL: SwiftShader wala renderer headless ka sabse bada nishan hai.
    try {
      const patchGL = (proto) => {
        if (!proto || proto.__fpPatched) return;
        const orig = proto.getParameter;
        proto.getParameter = function (param) {
          if (param === 37445) return prof.webgl.vendor;   // UNMASKED_VENDOR_WEBGL
          if (param === 37446) return prof.webgl.renderer; // UNMASKED_RENDERER_WEBGL
          return orig.call(this, param);
        };
        proto.__fpPatched = true;
      };
      if (window.WebGLRenderingContext) patchGL(WebGLRenderingContext.prototype);
      if (window.WebGL2RenderingContext) patchGL(WebGL2RenderingContext.prototype);
    } catch (_) {}
    // Screen: avail taskbar jitna kam, outer window inner se bada.
    try {
      def(screen, 'availWidth', prof.avail.width);
      def(screen, 'availHeight', prof.avail.height);
      def(screen, 'availLeft', 0);
      def(screen, 'availTop', 0);
      if (!prof.mobile) {
        def(window, 'outerWidth', prof.viewport.width);
        def(window, 'outerHeight', prof.viewport.height + 85);
        def(window, 'screenX', 0);
        def(window, 'screenY', 0);
      }
    } catch (_) {}
    // Connection: rtt=0 wala nishan hatao.
    try {
      if (navigator.connection) {
        def(navigator.connection, 'rtt', prof.mobile ? 100 : 50);
        def(navigator.connection, 'downlink', prof.mobile ? 10 : 10);
        def(navigator.connection, 'effectiveType', '4g');
        def(navigator.connection, 'saveData', false);
      }
    } catch (_) {}
    // Permissions: notifications prompt, baaki query asli wala.
    try {
      const origQuery = navigator.permissions && navigator.permissions.query
        ? navigator.permissions.query.bind(navigator.permissions) : null;
      if (origQuery) {
        navigator.permissions.query = (desc) => {
          if (desc && desc.name === 'notifications') {
            return Promise.resolve({ state: Notification.permission, onchange: null });
          }
          return origQuery(desc);
        };
      }
    } catch (_) {}
    // Battery: desktop Chrome me hota hai.
    try {
      if (!prof.mobile && !navigator.getBattery) {
        navigator.getBattery = () => Promise.resolve({
          charging: true, chargingTime: 0, dischargingTime: Infinity, level: 1,
          addEventListener: () => {}, removeEventListener: () => {},
        });
      }
    } catch (_) {}
    // Fonts: Windows/Android ke aam font "hai" bolo, warna Linux font
    // list pehchan ban jati hai. Sirf check() ka jawab, asal render waisa hi.
    try {
      if (document.fonts && document.fonts.check) {
        const origCheck = document.fonts.check.bind(document.fonts);
        const common = /arial|helvetica|times|georgia|verdana|tahoma|trebuchet|calibri|cambria|consolas|courier|segoe|roboto|noto|dejavu|liberation/i;
        document.fonts.check = (font, text) => {
          if (common.test(String(font || ''))) return true;
          return origCheck(font, text);
        };
      }
    } catch (_) {}
  };
}

// CDP se UA + client hints override: sec-ch-ua-* high-entropy header
// (Accept-CH par site mangti hai) bhi profile se match kare.
async function applyToPage(page, p) {
  try {
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setUserAgentOverride', {
      userAgent: p.userAgent,
      acceptLanguage: p.acceptLanguage || 'en-IN,en;q=0.9',
      platform: p.platform,
      userAgentMetadata: {
        brands: p.brands,
        fullVersionList: p.brands.map((b) => ({ brand: b.brand, version: `${b.version}.0.0.0` })),
        fullVersion: `${p.major}.0.0.0`,
        platform: p.uaPlatform,
        platformVersion: p.platformVersion,
        architecture: p.architecture,
        model: p.model,
        mobile: p.mobile,
        bitness: p.bitness,
        wow64: false,
      },
    });
    await session.detach().catch(() => {});
  } catch (_) { /* remote browser par CDP na mile to init script kaafi hai */ }
}

module.exports = { makeProfile, contextOptions, fixRequestHeaders, initScript, applyToPage };
