import { chromium } from 'playwright';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
const here = path.dirname(fileURLToPath(import.meta.url));
const file = 'file://' + path.resolve(process.argv[2] || path.join(here, '..', 'glp1pad.html'));
// The preinstalled chromium's build number changes when the container is
// rebuilt, so resolve it rather than pinning a path that goes stale.
function findChromium() {
  const root = '/opt/pw-browsers';
  if (!fs.existsSync(root)) return undefined;
  const dir = fs.readdirSync(root)
    .filter(d => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))[0];
  if (!dir) return undefined;
  // the inner folder has been 'chrome-linux' and 'chrome-linux64' across builds
  for (const sub of ['chrome-linux64', 'chrome-linux']) {
    const exe = path.join(root, dir, sub, 'chrome');
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}
const browser = await chromium.launch({ executablePath: findChromium() });
const page = await browser.newPage();
const errs = [];
page.on('pageerror', e => errs.push('pageerror: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
const t0 = Date.now();
await page.goto(file, { waitUntil: 'load' });
if (errs.length) { console.log('EARLY ERRORS:\n' + errs.join('\n')); }
await page.waitForFunction(() => typeof App !== 'undefined');
const loadMs = Date.now() - t0;

const tabs = await page.$$eval('nav.tabs button', bs => bs.map(b => b.dataset.tab));
const rows = [];
for (const t of tabs) {
  await page.click(`nav.tabs button[data-tab="${t}"]`);
  const r = await page.evaluate(tab => {
    const s = document.getElementById('tab-' + tab);
    if (!s) return { ok:false, why:'section missing' };
    const vis = getComputedStyle(s).display !== 'none';
    return { ok: vis, chars: s.innerText.trim().length };
  }, t);
  rows.push([t, r.ok ? 'renders' : 'FAIL ' + (r.why||'hidden'), r.chars + ' chars']);
}
// exercise the shared machinery the tab commits will lean on
const checks = {};
await page.click('nav.tabs button[data-tab="settings"]');
await page.fill('#set-clinic', 'Valley Metabolic Health');
await page.fill('#set-sig', 'Jane Smith, MD\nInternal Medicine');
checks.sigPreview = (await page.innerText('#sig-preview')).includes('Jane Smith');
await page.selectOption('#set-emr', 'epic');
checks.epicTokens = (await page.innerText('#emr-preview')).includes('@NAME@');
await page.selectOption('#set-emr', 'generic');
checks.genericTokens = (await page.innerText('#emr-preview')).includes('[patient name]');
checks.persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('glp1pad_v1')).data.clinic === 'Valley Metabolic Health');
await page.keyboard.press('Control+k');
checks.launcher = await page.isVisible('#qbox');
await page.keyboard.press('Escape');
await page.fill('#globalsearch', 'zzzznomatch');
checks.searchEmpty = (await page.innerText('#search-grid')).includes('No matches');
await page.fill('#globalsearch', '');

// --- tab 8 Document ---
await page.click('nav.tabs button[data-tab="document"]');
checks.phraseCards   = (await page.$$('#phrase-grid .card')).length >= 12;
checks.phraseCats    = (await page.$$('#phrase-cats .chip')).length >= 5;
checks.billingCards  = (await page.$$('#billing-body .comp-section')).length === 4;
checks.codeGroups    = (await page.$$('#code-groups .comp-section')).length === 6;
// a phrase opens, fills, and copies what you actually chose
await page.click('#phrase-grid .card >> nth=0');
checks.modalOpen = await page.isVisible('#modal .filled');
const inputs = await page.$$('#modal .filled input[type=text]');
if (inputs.length) await inputs[0].fill('TESTVALUE');
const collected = await page.evaluate(() => collectText(document.querySelector('#modal .filled')));
checks.fillCollects = inputs.length ? collected.includes('TESTVALUE') : collected.length > 0;
checks.emptyBlanks  = !collected.includes('{');
await page.click('#modal .modal-actions button >> nth=-1');
// the billing card reaches its attestation phrase
await page.click('#billing-body .comp-section >> nth=0 >> button.primary');
checks.billingToPhrase = (await page.innerText('#modal h3')).includes('G2211');
await page.click('#modal .modal-actions button >> nth=-1');
// every ICD-10 code shipped is one the FY2026 set marks billable
const parents = await page.evaluate(() => {
  const bad = ['E66.0','E66.8','E66.81','E88.81','Z68.3','Z68.4','Z91.1','Z91.12','Z91.14'];
  const shipped = [];
  (DATA.codes||[]).forEach(g => g.items.forEach(i => { if (i.code !== 'NOTE') shipped.push(i.code); }));
  return shipped.filter(c => bad.includes(c));
});
checks.noParentCodes = parents.length === 0;
if (parents.length) console.log('  non-billable parent codes shipped:', parents.join(', '));
// the dose-recommendation guard is visible on load
checks.doseGuard = await page.isVisible('#doseguard');

// --- the palette actually applies ---
// A stray tag or a bad rule can leave the whole :root block dropped by CSS
// error recovery while the text still sits in the file, so assert the
// computed values, never the source.
const css = await page.evaluate(() => {
  const root = getComputedStyle(document.documentElement);
  const need = ['--bg','--card','--ink','--muted','--accent','--accent-soft','--accent-ink','--line',
                '--sev-mild','--sev-mod','--sev-high','--sev-flag','--ok','--radius','--shadow'];
  const unset = need.filter(v => !root.getPropertyValue(v).trim());
  const btn = document.querySelector('nav.tabs button.active');
  return {
    unset,
    accent: root.getPropertyValue('--accent').trim(),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    activeTabInk: btn ? getComputedStyle(btn).color : '',
    styleTags: document.querySelectorAll('style').length
  };
});
checks.cssVarsSet   = css.unset.length === 0;
checks.cssAccent    = css.accent === '#6b3f6e';
checks.cssBodyPaint = css.bodyBg === 'rgb(248, 244, 245)';
checks.cssOneSheet  = css.styleTags === 1;
if (css.unset.length) console.log('  UNSET custom properties:', css.unset.join(', '));
if (css.bodyBg !== 'rgb(238, 242, 242)') console.log('  body background is', css.bodyBg, '- expected the warm neutral surface');

// --- tab 4 Coverage ---
await page.click('nav.tabs button[data-tab="coverage"]');
checks.covKinds   = (await page.$$('#cov-kind .chip')).length === 3;
checks.covComorb  = (await page.$$('#cov-comorb .chip')).length >= 14;
checks.covSavings = (await page.$$('#cov-savings .comp-section')).length === 5;
checks.covCompound= (await page.innerText('#cov-compound')).includes('503A');
// BMI arithmetic and the Z68 it maps to
await page.fill('#cov-wt', '232'); await page.fill('#cov-ht', '65');
const bmiNote = await page.innerText('#cov-bminote');
checks.covBmi     = (await page.inputValue('#cov-bmi')) === '38.6' && bmiNote.includes('Z68.38');
// the letter assembles from the fields
await page.fill('#cov-drug', 'semaglutide');
await page.fill('#cov-brand', 'Wegovy');
await page.selectOption('#cov-ind', 'chronic weight management');
await page.fill('#cov-a1c', '6.1');
await page.click('#cov-comorb .chip >> nth=0');
const trialInputs = await page.$$('#cov-trials input');
await trialInputs[0].fill('metformin'); await trialInputs[1].fill('2000 mg daily');
await trialInputs[2].fill('9 months');  await trialInputs[3].fill('inadequate response');
await page.fill('#cov-icd-search', 'E66.813');
await page.click('#cov-icd-results .chip >> nth=0');
const letter = await page.innerText('#cov-out');
checks.covLetter  = ['semaglutide (Wegovy)','chronic weight management','E66.813','metformin at 2000 mg daily for 9 months','Current BMI is 38.6','6.1 percent']
                      .every(f => letter.includes(f));
checks.covNoPHI   = letter.includes('Patient: ***') && letter.includes('Member ID: ***');
// letter type switches shape, and the denial block only shows where it belongs
checks.covDenialHidden = !(await page.isVisible('#cov-denialwrap'));
await page.click('#cov-kind .chip >> nth=1');
checks.covDenialShown  = await page.isVisible('#cov-denialwrap');
checks.covAppeal  = (await page.innerText('#cov-out')).startsWith('RE: Appeal of denial');
await page.click('#cov-kind .chip >> nth=2');
const p2p = await page.innerText('#cov-out');
checks.covP2P     = p2p.startsWith('PEER-TO-PEER PREP SHEET') && p2p.includes('OUTCOME');
// no payer criteria are shipped anywhere in the file
checks.covNoCriteria = await page.evaluate(() =>
  !/\b(BMI (?:of )?(?:27|30|35|40)\s*(?:or (?:above|greater)|\+)|must have (?:failed|tried)|plan requires)/i
    .test(JSON.stringify(COVER.SAVINGS) + COVER.COMORB.join(' ') + JSON.stringify(COVER.KINDS)));
// consequences of non-treatment feed the letter and the P2P sheet
await page.click('nav.tabs button[data-tab="coverage"]');
await page.click('#cov-kind .chip >> nth=0');   // back to the PA letter
checks.covConseqChips = (await page.$$('#cov-conseq .chip')).length === 16;
await page.click('button:has-text("Add the ones that fit")');
const fitted = await page.evaluate(() => COVER.conseq.length);
checks.covConseqFit  = fitted > 0 && fitted < 16;   // indication-scoped, not everything
checks.covConseqWarn = (await page.innerText('#cov-conseq-warn')).includes('selected');
checks.covConseqOnlyMatching = await page.evaluate(() => {
  const ind = document.getElementById('cov-ind').value;
  return COVER.conseq.every(k => COVER.CONSEQ.find(c => c.k === k).ind.includes(ind));
});
await page.fill('#cov-conseq-own', 'A1c has risen 0.8 points over four months despite adherence.');
const withCq = await page.innerText('#cov-out');
checks.covConseqInLetter = withCq.includes('WHAT UNTREATED DISEASE COSTS')
  && withCq.includes('A1c has risen 0.8 points')
  && withCq.indexOf('WHAT UNTREATED DISEASE COSTS') < withCq.indexOf('MEDICAL NECESSITY');
// the section states natural history, never an outcome claim for the drug
checks.covConseqNoDrugClaim = await page.evaluate(() =>
  !/\b(prevents?|reduces? the risk of|shown to (?:prevent|reduce)|proven to)\b/i
    .test(COVER.CONSEQ.map(c => c.t).join(' ')));
await page.click('#cov-kind .chip >> nth=2');
checks.covConseqInP2P = (await page.innerText('#cov-out')).includes('WHAT UNTREATED DISEASE COSTS');
checks.covZ68Complete = await page.evaluate(() => {
  const shipped = new Set();
  (DATA.codes||[]).forEach(g => g.items.forEach(i => { if (/^Z68\./.test(i.code)) shipped.add(i.code); }));
  // every code COVER.z68() can return has to be addable from the picker
  const reachable = [];
  for (let bmi = 20; bmi < 80; bmi += 0.5) reachable.push(COVER.z68(bmi));
  return [...new Set(reachable)].every(c => shipped.has(c));
});
await page.click('#cov-kind .chip >> nth=0');

// --- tab 6 Protect ---
await page.click('nav.tabs button[data-tab="protect"]');
checks.prLevels  = (await page.$$('#pr-level .chip')).length === 3;
checks.prFall    = (await page.$$('#pr-fall .chip')).length === 12;
checks.prEvidence= (await page.$$('#pr-ev .comp-section')).length === 6;
checks.prPillars = (await page.$$('#pr-pillars .chip')).length === 6;
// protein: Devine IBW then adjusted body weight, verified against hand arithmetic
await page.selectOption('#pr-sex','f');
await page.fill('#pr-ht','65'); await page.fill('#pr-wt','232');
const prot = await page.evaluate(() => PROTECT.bodyWeights());
const ibw = 45.5 + 2.3*5, kg = 232/2.20462, abw = ibw + 0.4*(kg - ibw);
checks.prIBW = Math.abs(prot.ibw - ibw) < 0.01 && Math.abs(prot.abw - abw) < 0.01 && prot.over === true;
const ptxt = await page.innerText('#pr-protein-out');
checks.prProteinOut = ptxt.includes('Adjusted body weight') && /\d+ g of protein a day/.test(ptxt);
// below ideal weight there is nothing to adjust, and the output must say so
await page.fill('#pr-wt','100');
const low = await page.evaluate(() => PROTECT.bodyWeights());
checks.prNoAdjustLow = low.over === false && Math.abs(low.abw - low.kg) < 0.01
  && (await page.innerText('#pr-protein-out')).includes('no adjustment is applied');
await page.fill('#pr-wt','232');
// training prescription changes with level, and prints bilingually
const rx1 = await page.innerText('#pr-rx');
await page.click('#pr-level .chip >> nth=2');
checks.prRxChanges = (await page.innerText('#pr-rx')) !== rx1;
await page.click('#pr-level .chip >> nth=0');
// falls: a prior fall alone escalates to the red block
await page.click('#pr-fall .chip >> nth=1');
checks.prFallRed = (await page.$$('#pr-fall-out .redflag')).length === 1;
// calcium arithmetic and the vitamin D bands
await page.fill('#pr-dairy','1'); await page.fill('#pr-vitd','16');
const cad = await page.innerText('#pr-cad-out');
checks.prCalcium = cad.includes('300 mg from food') && cad.includes('below the intake')
  && cad.includes('deficient');
await page.fill('#pr-vitd','34');
checks.prVitDOk = (await page.innerText('#pr-cad-out')).includes('sufficient range');
// the plan builder holds its limits and goes bilingual
await page.click('#pr-pillars .chip >> nth=0');
await page.click('#pr-pillars .chip >> nth=1');
await page.click('#pr-pillars .chip >> nth=2');
checks.prPillarCap = await page.evaluate(() => PROTECT.pillars.length === 2);
const goalChips = await page.$$('#pr-goals .chip');
for (let i = 0; i < 4 && i < goalChips.length; i++) await goalChips[i].click();
checks.prGoalCap = await page.evaluate(() => PROTECT.goals.length === 3);
await page.click('#pr-lang .chip >> nth=1');
checks.prSpanish = await page.evaluate(() => {
  const t = PROTECT.planText('es');
  return t.includes('POR QUÉ ESTO IMPORTA') && t.includes('MI META DE PROTEÍNA') && t.includes('CUÁNDO LLAMARNOS');
});
checks.prEnglish = await page.evaluate(() => PROTECT.planText('en').includes('MY PROTEIN TARGET'));
// every ported goal carries both languages
checks.prBilingualGoals = await page.evaluate(() =>
  PROTECT_DATA.PILLARS.every(p => p.goals.every(g => g.en && g.es && g.en !== g.es)));
await page.click('#pr-lang .chip >> nth=0');
// stopping plan
await page.selectOption('#pr-stopwhy','cost, or coverage has ended');
const stop = await page.innerText('#pr-stop-out');
checks.prStop = stop.includes('WHAT CARRIES OVER') && stop.includes('Manufacturer savings')
  && stop.includes('not as a personal failure');
// the Spanish printables must be Spanish throughout, not Spanish headings
// wrapped around English body text
checks.prRxBilingual = await page.evaluate(() =>
  PROTECT_DATA.LEVELS.every(l =>
    l.daysEs && l.progEs && l.careEs &&
    Array.isArray(l.workEs) && l.workEs.length === l.work.length &&
    l.daysEs !== l.days && l.progEs !== l.prog));
checks.prRxEsPrints = await page.evaluate(() => {
  const out = []; const orig = App.printSheet;
  App.printSheet = (t, body) => out.push(body);
  PROTECT_DATA.LEVELS.forEach(l => { PROTECT.level = l.k; PROTECT.printRx('es'); });
  PROTECT.printStop('es'); App.printSheet = orig; PROTECT.level = 'none';
  const all = out.join('\n');
  // any of these surfacing in a Spanish sheet means an untranslated field leaked
  return !/(sets? of|times a week|repetitions|Soreness|feels easy|dumbbell|push-ups|minutes\b)/i.test(all);
});

// FITT: every level answers all four questions for each modality it carries
checks.fittComplete = await page.evaluate(() =>
  PROTECT_DATA.LEVELS.every(l => {
    if (!l.fitt || !l.fitt.vp || !l.fitt.vpEs) return false;
    return ['aer','res','bal'].every(k => {
      const m = l.fitt[k];
      if (!m) return k === 'bal';           // balance is optional, the other two are not
      return ['f','i','t','ty'].every(x => m[x] && m[x + 'Es'] && m[x] !== m[x + 'Es']);
    });
  }) && PROTECT_DATA.LEVELS.every(l => l.fitt.aer && l.fitt.res));
await page.click('nav.tabs button[data-tab="protect"]');
await page.click('#pr-level .chip >> nth=0');
const fittBoxes = await page.$$('#pr-rx .fitt');
checks.fittRender = fittBoxes.length === 4;  // aerobic, resistance, balance, progression
checks.fittRows = (await page.$$('#pr-rx .fitt-row')).length === 13;  // 4+4+4 plus progression
const fittText = await page.innerText('#pr-rx');
checks.fittLabels = ['FREQUENCY','INTENSITY','TIME','TYPE'].every(k => fittText.includes(k));
// a level without balance shows three boxes, not a blank one
await page.click('#pr-level .chip >> nth=1');
checks.fittOptionalBal = (await page.$$('#pr-rx .fitt')).length === 3;
await page.click('#pr-level .chip >> nth=0');
// the note copies in FITT order
checks.fittNote = await page.evaluate(() => {
  const t = PROTECT.rxText();
  return t.includes('FITT format') && t.includes('Aerobic - frequency:')
    && t.indexOf('intensity:') < t.indexOf('time:') && t.indexOf('time:') < t.indexOf('type:');
});
// and the printed sheet carries the four questions, in both languages
checks.fittPrintEn = await page.evaluate(() => {
  const out = []; const o = App.printSheet;
  App.printSheet = (t, b) => out.push(b); PROTECT.printRx('en'); App.printSheet = o;
  return ['How often:','How hard:','How long:','What to do:','HOW TO PROGRESS'].every(k => out[0].includes(k));
});
checks.fittPrintEs = await page.evaluate(() => {
  const out = []; const o = App.printSheet;
  App.printSheet = (t, b) => out.push(b); PROTECT.printRx('es'); App.printSheet = o;
  return ['SU PLAN DE EJERCICIO','Cada cuándo:','Qué tan fuerte:','Cuánto tiempo:','Qué hacer:','CÓMO AVANZAR'].every(k => out[0].includes(k))
    && !/How often|How hard|repetitions|week\b/i.test(out[0]);
});
// --- tab 7 Educate ---
await page.click('nav.tabs button[data-tab="educate"]');
checks.eduCards = (await page.$$('#instr-grid .card')).length === 8;
// every sheet is bilingual, and the Spanish is a real translation
checks.eduBilingual = await page.evaluate(() =>
  DATA.instructions.length === 8 &&
  DATA.instructions.every(i => i.body && i.bodyEs && i.bodyEs !== i.body
    && i.bodyEs.length > i.body.length * 0.6 && i.cat));
checks.eduEsBadge = (await page.$$('#instr-grid .esbadge')).length === 8;
// the required eight topics are all present
checks.eduTopics = await page.evaluate(() => {
  const want = ['inject','missed','nausea','hydration','steps','muscle','stopping','call'];
  const have = DATA.instructions.map(i => i.id.replace('h-',''));
  return want.every(w => have.includes(w));
});
// opening a sheet, switching to Spanish, and printing carries Spanish through
await page.click('#instr-grid .card >> nth=0');
checks.eduLangToggle = (await page.$$('#modal .langtoggle button')).length === 2;
const printed = await page.evaluate(() => {
  const out = []; const orig = window.print; let title = '', clinic = '';
  window.print = () => { title = document.getElementById('pr-title').textContent;
                         clinic = document.getElementById('pr-clinic').textContent;
                         out.push(document.getElementById('pr-body').textContent); };
  document.querySelectorAll('#modal .langtoggle button')[1].click();   // Español
  document.querySelectorAll('#modal .modal-actions button')[0].click(); // Print
  window.print = orig;
  return { body: out[0] || '', title, clinic };
});
checks.eduEsPrints = /LLÁMENOS|CÓMO|QUÉ/.test(printed.body) && !/CALL US IF|WHAT IS NORMAL/.test(printed.body);
await page.click('#modal .modal-actions button >> nth=-1');
// practice name reaches the printed sheet
await page.click('nav.tabs button[data-tab="settings"]');
await page.fill('#set-clinic', 'Valley Metabolic Health');
await page.click('nav.tabs button[data-tab="educate"]');
checks.eduClinicBar = (await page.innerText('#edu-clinic')).includes('Valley Metabolic Health');
const withClinic = await page.evaluate(() => {
  let clinic = ''; const orig = window.print;
  window.print = () => { clinic = document.getElementById('pr-clinic').textContent; };
  App.printSheet('x', 'y', 'en'); window.print = orig; return clinic;
});
checks.eduClinicPrints = withClinic === 'Valley Metabolic Health';
// packet builder lists all eight and prints one page each
await page.click('button:has-text("Build a handout packet")');
checks.eduPacket = (await page.$$('#pk-list .chip')).length === 8;
const pages = await page.evaluate(() => {
  const orig = window.print; let n = 0;
  window.print = () => { n = document.querySelectorAll('#printpacket .pk').length; };
  Packet.sel = DATA.instructions.map(i => i.id); Packet.print();
  window.print = orig; return n;
});
checks.eduPacketPages = pages === 8;
await page.evaluate(() => { Packet.sel = []; App.closeModal(); });
// a stored library from an older build still receives the new content
checks.eduSeeds = await page.evaluate(() => DEFAULT_DATA.version >= 2);

// --- tab 5 Monitor ---
await page.click('nav.tabs button[data-tab="monitor"]');
checks.monBaseline = (await page.$$('#mon-base .chip')).length === 24;
checks.monRenalChips = (await page.$$('#mon-renal .chip')).length === 10;
checks.monDexa = (await page.innerText('#mon-dexa')).includes('baseline before or early');
// the per-drug gap is declared, not silently missing
const gapText = (await page.innerText('#mon-drugnote')).toLowerCase();  // .actbadge uppercases via CSS
checks.monGapDeclared = gapText.includes('not built') && gapText.includes('todo')
  && gapText.includes('would be written from memory');
// date arithmetic, checked against dates computed here
await page.fill('#mon-today','2026-10-08');
await page.fill('#mon-vis','4'); await page.selectOption('#mon-visunit','w');
await page.fill('#mon-lab','7'); await page.selectOption('#mon-labunit','d');
const sched = await page.innerText('#mon-sched');
const mk = (y,m,d) => new Date(y,m,d).toLocaleDateString(undefined,{weekday:'short',year:'numeric',month:'short',day:'numeric'});
checks.monDates = sched.includes(mk(2026,10,5)) && sched.includes(mk(2026,9,29));
// a lead time that lands in the past is called out rather than printed silently
await page.fill('#mon-lab','40');
checks.monLeadWarn = (await page.innerText('#mon-sched')).includes('already past');
await page.fill('#mon-lab','7');
// two scales are never drawn on one frame
checks.monTwoCharts = await page.evaluate(() =>
  !!document.getElementById('mon-wt-chart') && !!document.getElementById('mon-a1c-chart'));
// trend chart renders, labels only the endpoints, and offers a table
await page.evaluate(() => {
  MONITOR.wt = [{t:'Jan',v:'232'},{t:'Apr',v:'219'},{t:'Jul',v:'208'},{t:'Oct',v:'201'}];
  MONITOR.rows('wt');
});
checks.monChartDots = (await page.$$('#mon-wt-chart svg circle')).length === 12;  // ring+dot+hit per point
checks.monEndLabels = await page.evaluate(() => {
  const t = [...document.querySelectorAll('#mon-wt-chart svg text')].map(e => e.textContent);
  return t.filter(x => x === '232.0' || x === '201.0').length === 2 && !t.includes('219.0');
});
checks.monTable = (await page.$$('#mon-wt-chart details table tr')).length === 4;
// hovering a point shows its value; the hit target is larger than the mark
checks.monHover = await page.evaluate(() => {
  const hits = [...document.querySelectorAll('#mon-wt-chart svg circle')].filter(c => c.getAttribute('r') === '16');
  const dots = [...document.querySelectorAll('#mon-wt-chart svg circle')].filter(c => c.getAttribute('r') === '4');
  if (hits.length !== 4 || dots.length !== 4) return false;
  const tip = document.querySelector("#mon-wt-chart .charttip");
  hits[1].dispatchEvent(new MouseEvent('mouseenter'));
  const shown = tip.style.opacity === '1' && tip.textContent.includes('Apr') && tip.textContent.includes('219.0');
  hits[1].dispatchEvent(new MouseEvent('mouseleave'));
  return shown && tip.style.opacity === '0';
});
checks.monAria = (await page.getAttribute('#mon-wt-chart svg','aria-label')).includes('Weight over 4 readings');
const stats = await page.innerText('#mon-wt-chart');
checks.monStats = stats.includes('201.0 lb') && stats.includes('-31.0') && stats.includes('-13.4%');
// the tile caption has to sit under its number, not run on after it
checks.monStatLayout = await page.evaluate(() => {
  const t = document.querySelector('#mon-wt-chart .stat');
  if (!t) return false;
  const cap = t.querySelector('span'), num = t.querySelector('b');
  return getComputedStyle(cap).display === 'block'
    && cap.getBoundingClientRect().top >= num.getBoundingClientRect().bottom - 2;
});
// one reading is not a trend
await page.evaluate(() => { MONITOR.a1c = [{t:'Jan',v:'7.8'}]; MONITOR.rows('a1c'); });
checks.monOnePoint = (await page.innerText('#mon-a1c-chart')).includes('One reading entered');
// renal: volume context plus additive drugs escalates
await page.fill('#mon-egfr0','78'); await page.fill('#mon-egfr1','52');
checks.monRenalDrop = (await page.innerText('#mon-renal-out')).includes('33 percent');
checks.monRenalRed = (await page.$$('#mon-renal-out .redflag')).length === 1;
await page.fill('#mon-egfr0',''); await page.fill('#mon-egfr1','');
await page.click('#mon-renal .chip >> nth=0');
await page.click('#mon-renal .chip >> nth=2');
checks.monRenalCombo = (await page.$$('#mon-renal-out .redflag')).length === 1
  && (await page.innerText('#mon-renal-out')).includes('Hold what is additive');
// nothing on this tab persists
checks.monNoPersist = await page.evaluate(() => {
  // meta holds only timestamps and the last tab name; its digits can match a test value by chance
  const st = JSON.parse(localStorage.getItem('glp1pad_v1') || '{}'); delete st.meta;
  const raw = JSON.stringify(st);
  return !raw.includes('232') && !raw.includes('mon-') && !/"wt":\[/.test(raw);
});

// ---- navigation ----
const activeTab = () => page.$$eval('section.tab.active', s => s.map(x => x.id).join());
// clearing the search box returns to the tab you were on, never a blank page
await page.click('nav.tabs button[data-tab="protect"]');
await page.fill('#globalsearch', 'nausea');
await page.fill('#globalsearch', '');
checks.navSearchBack = (await activeTab()) === 'tab-protect';
// Alt+digit jumps to a numbered tab
await page.keyboard.press('Alt+5');
checks.navAltDigit = (await activeTab()) === 'tab-monitor';
// New patient needs a second click, then clears visit fields, keeps the tab and the library
await page.click('nav.tabs button[data-tab="coverage"]');
await page.fill('#cov-wt', '199');
await page.click('.hdr-actions button:has-text("New patient")');
checks.navNewPtArms = (await page.inputValue('#cov-wt')) === '199'
  && (await page.innerText('.hdr-actions button >> nth=0')) === 'Clear all fields?';
await Promise.all([page.waitForNavigation(), page.click('.hdr-actions button >> nth=0')]);
await page.waitForFunction(() => typeof App !== 'undefined');
checks.navNewPtClears = (await page.inputValue('#cov-wt')) === ''
  && (await activeTab()) === 'tab-coverage'
  && (await page.evaluate(() => DATA.phrases.length)) > 0;

// ---- tabs 1 to 3 (label content) and typed-once weight and height ----
await page.click('nav.tabs button[data-tab="start"]');
checks.startGrid = (await page.$$('#start-grid tr')).length === 10
  && (await page.$$eval('#start-grid tr:first-child th', t => t.length)) === 10;
await page.fill('#start-wt', '232'); await page.fill('#start-ht', '65');
checks.startBmi = (await page.innerText('#start-bmi-out')).startsWith('BMI 38.6');
checks.carryOut = (await page.inputValue('#cov-wt')) === '232' && (await page.inputValue('#pr-ht')) === '65'
  && (await page.inputValue('#cov-bmi')) === '38.6';
await page.click('nav.tabs button[data-tab="protect"]');
await page.fill('#pr-wt', '210');
await page.click('nav.tabs button[data-tab="start"]');
checks.carryBack = (await page.inputValue('#start-wt')) === '210' && (await page.inputValue('#cov-wt')) === '210';
await page.click('#start-contra .chip[data-k="mtc-f"]');
checks.startContra = (await page.$$('#start-contra-out .redflag')).length === 1
  && (await page.innerText('#start-note')).includes('contraindication present');
await page.click('#start-contra .chip[data-k="none"]');
checks.startNone = (await page.$$('#start-contra-out .redflag')).length === 0
  && (await page.innerText('#start-note')).includes('none present');
// no screen on Start may name a dose
checks.startNoDose = !/\d\s?mg\b/.test(await page.innerText('#start-body'));
await page.evaluate(() => TITRATE.pick('wegovy'));
await page.click('nav.tabs button[data-tab="titrate"]');
await page.fill('#tit-start', '2026-12-07');
const titText = await page.evaluate(() => TITRATE.text());
checks.titSchedule = (await page.$$('#tit-table tr')).length === 6 && titText.includes('0.25 mg once weekly')
  && titText.includes('Jan 4, 2027') && titText.includes('revised 6/2026');
checks.titEveryDrug = await page.evaluate(() => GLP_LABELS.every(l => {
  TITRATE.pick(l.k);
  return document.querySelectorAll('#tit-table tr').length === l.sched.length + 1
    && !!document.querySelector('#tit-out a[href^="https://dailymed.nlm.nih.gov/"]') && l.missed.length > 0;
}));
await page.click('nav.tabs button[data-tab="sidefx"]');
await page.click('#sx-sx .chip >> nth=0'); await page.click('#sx-tier .chip[data-k="high"]');
checks.sxNote = (await page.innerText('#sx-note')).includes('Severity: severe')
  && (await page.innerText('#sx-note')).includes('asked about and absent');
await page.click('#sx-flags .chip[data-k="panc"]');
checks.sxFlag = (await page.$$('#sx-flag-out .redflag')).length === 1
  && (await page.innerText('#sx-note')).includes('Red flags present');
// nothing typed on these tabs reaches storage, and the file makes no network calls
checks.noPhiStored = await page.evaluate(() => {
  const st = JSON.parse(localStorage.getItem('glp1pad_v1') || '{}');
  const raw = JSON.stringify({data: st.data, favs: st.favs});
  return !raw.includes('2026-12-07') && !raw.includes('232') && !raw.includes('210')
    && Object.keys(st).sort().join() === 'data,favs,meta,seededVersion'
    && Object.keys(st.meta).every(k => ['firstRun','lastTab','lastExport','snoozeUntil'].includes(k))
    && Object.entries(st.meta).every(([k, v]) => k === 'lastTab' ? /^[a-z]+$/.test(v) : typeof v === 'number')
    && Object.keys(localStorage).length === 1 && sessionStorage.length === 0 && document.cookie === '';
});
checks.noNetwork = !/fetch\(|XMLHttpRequest|sendBeacon|WebSocket|indexedDB/.test(
  await page.evaluate(() => document.documentElement.outerHTML));

console.log('load: ' + loadMs + ' ms   size: ' + (await page.evaluate(()=>document.documentElement.outerHTML.length)/1024).toFixed(1) + ' KB DOM');
console.log('');
for (const [a,b,c] of rows) console.log('  ' + a.padEnd(10) + b.padEnd(10) + c);
console.log('');
for (const [k,v] of Object.entries(checks)) console.log('  ' + k.padEnd(16) + (v ? 'pass' : 'FAIL'));
console.log('');
console.log(errs.length ? 'ERRORS:\n' + errs.join('\n') : 'no console or page errors');
await browser.close();
process.exit(errs.length || rows.some(r=>r[1].startsWith('FAIL')) || Object.values(checks).some(v=>!v) ? 1 : 0);
