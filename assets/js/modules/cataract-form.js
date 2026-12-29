'use strict';
// ─── THEATRE · MOH CATARACT FORM ───────────────────────────────────────────
// The Ministry of Health form of a cataract case, laid out as on paper: one per operated eye, the
// same form wherever it is opened (Theatre, Post-Op or its own list). cfPaper() draws it both to
// fill in and to print. Boxes the records already answer come filled in and are marked until saved.

const CF = { form: null, dirty: false, page: 1, eye: null, bookingId: null };

const CF_CSS = `
.cf-paper{width:920px;margin:0 auto;background:#fff;color:#111;border:2px solid #222;font:12.5px Arial,sans-serif;box-sizing:border-box}
.cf-paper *{box-sizing:border-box}
.cf-paper .hd{text-align:center;font-weight:700;padding:10px;border-bottom:3px double #222}
.cf-paper .s{border-bottom:1.5px solid #222;padding:8px 10px}.cf-paper .s:last-child{border-bottom:0}.cf-paper .pad{padding:8px 10px}
.cf-paper p{margin:5px 0}.cf-paper .cols{display:grid;gap:8px}.cf-paper .rt{text-align:right}
.cf-paper .apart{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap}
.cf-paper input,.cf-paper textarea,.cf-paper select{font:inherit;color:#111;background:#fff}
.cf-paper .t{border:0;border-bottom:1px solid #222}.cf-paper .b{border:1px solid #222;height:22px;text-align:center;padding:0 2px;border-radius:0}
.cf-paper span.t{display:inline-block;min-height:17px;vertical-align:bottom;text-align:left;padding:0 3px;overflow-wrap:anywhere}
.cf-paper span.b{display:inline-block;line-height:20px;vertical-align:middle;font-weight:700}
.cf-paper .r{display:inline-flex;align-items:center;justify-content:flex-end;gap:4px;margin-right:8px}
.cf-paper .r i{display:inline-block;width:12px;height:12px;border:1px solid #222;font:700 12px/11px Arial;text-align:center}
.cf-paper .stack{display:flex;flex-direction:column;align-items:flex-start;gap:3px}
.cf-paper .va{display:grid;grid-template-columns:240px 100px 100px;gap:4px;margin:8px 0;align-items:center}.cf-paper .va>span:nth-child(3n+1){text-align:right}
.cf-paper .side{border-left:1.5px solid #222;display:flex;flex-direction:column}
.cf-paper .key{display:grid;grid-template-columns:1fr 1.4fr;grid-template-rows:repeat(8,auto);grid-auto-flow:column;gap:2px 8px;margin-top:6px}
.cf-paper .clin{border-top:1.5px solid #222;flex:1;display:flex;flex-direction:column;text-align:center}
.cf-paper .clin textarea,.cf-paper .clin div{flex:1;border:0;resize:none;min-height:150px;width:100%;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere;margin-top:4px}
.cf-paper table{width:100%;border-collapse:collapse;margin-top:6px}.cf-paper th,.cf-paper td{padding:3px;text-align:left}`;

const CF_SCREEN_CSS = `
.cf-paper .cf-filled{background:#FEF3C7}.cf-paper label.cf-filled{border-radius:3px}
.cf-paper .cf-error{outline:2px solid #DC2626;outline-offset:1px}
.cf-paper :disabled{opacity:1;color:#111}
#modal-cataract-form .modal{max-width:1010px}`;

const CF_VA = ['6/6', '6/9', '6/12', '6/18', '6/24', '6/36', '6/60', '3/60', '1/60', 'PL+', 'NPL', 'Cannot examine, believed <6/60', 'Cannot examine, believed >6/60'];
const CF_VISITS = [['d', 'At discharge'], ['w1', '1-3 wks p.o.'], ['w4', '4-11 wks p.o.'], ['w12', '12+ wks p.o.']];

/** The form as HTML. `mode`: 'edit', 'read' (on screen, locked) or 'print' (plain text and ticks). */
function cfPaper(answers, mode, filled = []) {
  const d = answers || {};
  const esc = v => KSI.esc(v ?? '');
  const print = mode === 'print';
  const off = mode === 'read' ? ' disabled' : '';
  const mark = k => (filled.includes(k) ? ' cf-filled' : '');
  // Text on a line, a small box, a vision category box, a tick, a column of ticks.
  const T = (k, w = 80, max = 100, type = 'text') => print
    ? `<span class="t" style="width:${w}px">${esc(type === 'date' && d[k] ? uiDate(d[k]) : d[k])}</span>`
    : `<input class="t${mark(k)}" name="${k}" type="${type}" value="${esc(d[k])}" maxlength="${max}" style="width:${w}px"${type === 'date' ? ` max="${uiToday()}"` : ''}${off}>`;
  const X = (k, w = 42) => print
    ? `<span class="b" style="width:${w}px">${esc(d[k])}</span>`
    : `<input class="b${mark(k)}" name="${k}" value="${esc(d[k])}" maxlength="7" inputmode="decimal" autocomplete="off" style="width:${w}px"${off}>`;
  const V = k => print
    ? X(k)
    : `<select class="b${mark(k)}" name="${k}" style="width:62px"${off}><option value=""></option>${CF_VA.map((v, i) =>
        `<option value="${i + 1}"${String(d[k]) === String(i + 1) ? ' selected' : ''}>${i + 1} - ${esc(v)}</option>`).join('')}</select>`;
  const R = (k, n, label = '') => {
    const on = String(d[k]) === String(n);
    return print
      ? `<span class="r">${esc(label)} <i>${on ? 'X' : ''}</i><small>(${n})</small></span>`
      : `<label class="r${on ? mark(k) : ''}">${esc(label)} <input type="radio" name="${k}" value="${n}"${on ? ' checked' : ''}${off || (k === 'eye' ? ' disabled' : '')}><small>(${n})</small></label>`;
  };
  const L = (k, labels, from = 1) => labels.map((label, i) => R(k, i + from, label)).join('');
  const lens = ['Clear lens', 'Opacity, not ready for operation', 'Operable cataract', 'Inoperable cataract', 'Aphakia', 'Pseudophakia', 'Cannot examine'];
  const yesNo = print ? X('dis', 28) : `<select class="b" name="dis" style="width:46px"${off}><option value=""></option>${['Y', 'N'].map(v => `<option${d.dis === v ? ' selected' : ''}>${v}</option>`).join('')}</select>`;

  return `
<div class="hd">UNITED REPUBLIC OF TANZANIA<br>MINISTRY OF HEALTH<br>NATIONAL EYE CARE PROGRAM</div>
<div class="s cols" style="grid-template-columns:1fr 270px">
  <div><b>A. PATIENT</b><p>Name: ${T('name', 420, 200)}</p><p>Address: ${T('address', 405, 300)}</p><p>Sex: ${R('sex', 1, 'Male:')} ${R('sex', 2, 'Female:')}</p></div>
  <div class="rt"><p>Hospital Reg. No.: ${T('reg', 120, 30)}</p><p>Age (years): ${X('age')}</p><p>Disability (Y/N) ${yesNo} Specify ${T('disx', 80)}</p></div>
</div>
<div class="s cols" style="grid-template-columns:1.6fr 1fr;padding:0;gap:0">
  <div class="pad"><b>B. PRE-OPERATIVE EXAMINATION</b>
    <div class="va"><b>Visual Acuity:</b><u>Right eye</u><u>Left eye</u>
      <span>Presenting:</span><span>VA ${V('vaPR')}</span><span>VA ${V('vaPL')}</span>
      <span>'Best' or pinhole:</span><span>VA ${V('vaBR')}</span><span>VA ${V('vaBL')}</span></div>
    <div class="va"><b>Lens Examination:</b><span></span><span></span>${lens.map((label, i) => `<span>${label}:</span>${R('lensR', i + 1)}${R('lensL', i + 1)}`).join('')}</div>
    <p><b>Other ocular pathology in the eye to be operated, likely to affect outcome:</b></p>
    <div class="stack">${L('path', ['Corneal scar:', 'Old iritis:', 'Retinal disease (Diabetes, AMD, etc.):', 'Glaucoma:', 'Other & specify:', 'None:'])}<p>Specify: ${T('pathx', 260, 200)}</p></div>
  </div>
  <div class="side"><div class="pad"><b>Category of Visual Acuity (Snellen 6 m)</b><div class="key">${CF_VA.map((v, i) => `<span>${i + 1}&emsp;${esc(v)}</span>`).join('')}</div></div>
    <div class="pad clin"><u>CLINICAL DATA</u>${print ? `<div>${esc(d.clin)}</div>` : `<textarea name="clin" maxlength="1000" aria-label="Clinical data"${off}>${esc(d.clin)}</textarea>`}</div></div>
</div>
<div class="s">
  <div class="apart"><span><b>Optional:</b> Eye to be operated: ${R('eye', 1, 'Right:')} ${R('eye', 2, 'Left:')}</span><span><b>Biometry:</b> K1: ${X('k1', 70)} K2: ${X('k2', 70)}</span></div>
  <p>Refraction: sp ${X('sp', 70)} cyl ${X('cyl', 70)} axis ${X('axis', 60)}</p>
  <div class="apart"><span>Targeted post-op. spherical equivalent: sp ${X('target', 70)}</span><span>Axial length: ${X('al', 70)}</span></div>
</div>
<div class="s cols" style="grid-template-columns:1fr 1.4fr">
  <div><b>C: SURGERY</b><p><b>Date of operation:</b> ${T('date', 130, 10, 'date')}</p><p><b>Place of operation:</b></p>
    <div class="stack">${L('place', ['Base hospital:', 'Other hospital:', 'Out of hospital:'])}</div>
    <div class="cols" style="grid-template-columns:1fr 1fr;margin-top:6px"><div class="stack"><b>Type of surgery:</b>${L('type', ['ICCE:', 'ECCE:', 'SICS:', 'Phaco:'])}</div>
      <div class="stack"><b>IOL:</b>${L('iol', ['PC-IOL:', 'AC-IOL:', 'No IOL:'])}</div></div></div>
  <div><p>Hospital / camp ID: ${T('hosp', 180, 40)}</p><p>Surgeon ID: ${T('surgeon', 220)}</p><p>Training</p>
    <div class="stack">${L('train', ['Ophthalmologist:', 'Resident / trainee:', 'Cataract surgeon:'])}</div>
    <p><b>Operative complications in operated eye:</b></p>
    <div class="cols" style="grid-template-columns:1.5fr 1fr"><div class="stack">${L('comp', ['None:', 'Capsule rupture without vitreous loss:', 'Capsule rupture with vitreous loss:', 'Zonular dehiscence:', 'Retained lens matter:'])}</div>
      <div class="stack">${L('comp', ['Wound leak:', 'Striate keratopathy:', 'Endophthalmitis:', 'Others:'], 6)}</div></div></div>
</div>
<div class="s cols" style="grid-template-columns:repeat(4,1fr)">
  <div class="stack"><b>Optional: Section:</b>${L('section', ['corneal:', 'limbal:', 'tunnel:'])}</div>
  <div class="stack"><b>Capsulotomy:</b>${L('capsu', ['linear:', 'ccc:', 'can opener:', 'other:'])}</div>
  <div><p><b>Type IOL:</b> ${T('ioltype', 100, 60)}</p><p>IOL power ${X('iolpow', 70)}</p></div>
  <div class="stack"><b>Suture:</b>${L('suture', ['no suture:', 'continuous:', 'interrupted:'])}<p>No. of sutures ${X('nsut')}</p></div>
</div>
<div class="s"><b>D. VISUAL ACUITY OF OPERATED EYE POST-OP.</b>
  <table><tr><th>Follow-up visits</th><th>Presenting VA</th><th>'Best' VA</th><th colspan="4">Cause of presenting vision &lt;6/60 (Key 8, 9, 10, 11, 12)<br>Select. / Surg. / Specs. / Sequel.</th><th colspan="3">Optional: post-op refraction<br>sp / cyl / axis</th></tr>
  ${CF_VISITS.map(([k, label]) => `<tr><td>${label} ${k === 'd' ? `${X('days')} days post-op.` : T(`${k}date`, 125, 10, 'date')}</td><td>${V(`${k}p`)}</td><td>${V(`${k}b`)}</td>
    ${[1, 2, 3, 4].map(n => `<td>${k === 'd' && n === 4 ? '' : R(`${k}c`, n)}</td>`).join('')}${['sp', 'cy', 'ax'].map(x => `<td>${X(k + x, 48)}</td>`).join('')}</tr>`).join('')}</table>
</div>`;
}

// ─── Opening and saving ───────────────────────────────────────────────────

/** The button that opens the form; only a cataract case carries one. */
function cfButton(b, small = false) {
  if (!b?.is_cataract || b.status === 'cancelled') return '';
  return small
    ? `<button class="action-btn action-edit" type="button" onclick="event.stopPropagation(); cfOpen(${b.id})">MOH Cataract Form</button>`
    : `<button class="btn btn-secondary btn-sm" type="button" onclick="cfOpen(${b.id})">MOH Cataract Form</button>`;
}

async function cfOpen(bookingId, eye = '') {
  let form;
  try {
    ({ form } = await KSI.get(`theatre/bookings/${bookingId}/cataract-form`, eye ? { eye } : {}));
  } catch (error) {
    KSI.reportError(error, null, 'Cannot open the form');
    return;
  }
  cfShow(form);
  openModal('modal-cataract-form');
}

function cfShow(form) {
  CF.form = form;
  CF.dirty = false;
  if (!document.getElementById('moh-style')) {
    document.head.insertAdjacentHTML('beforeend', `<style id="moh-style">${CF_CSS}${CF_SCREEN_CSS}</style>`);
  }
  document.getElementById('moh-title').textContent = `MOH Cataract Form: ${form.eye === 'right' ? 'Right' : 'Left'} eye`;
  document.getElementById('moh-subtitle').textContent = `${form.answers.name || ''} · ${form.booking_no}`;
  document.getElementById('moh-eyes').innerHTML = form.eyes.length > 1 ? form.eyes.map(eye =>
    `<button class="tab-btn${eye === form.eye ? ' active' : ''}" type="button" onclick="cfSwitchEye('${eye}')">${eye === 'right' ? 'Right' : 'Left'} eye</button>`).join('') : '';
  document.getElementById('moh-eyes').style.display = form.eyes.length > 1 ? '' : 'none';
  const filled = form.can_edit && form.filled.length;
  document.getElementById('moh-note').textContent = [
    form.saved ? `Last saved by ${form.saved_by}, ${KSI.fmtDateTime(form.saved_at)}.` : 'Not saved yet.',
    filled ? 'Yellow boxes were filled in from the patient\'s records: check them, then save.' : '',
    form.can_edit ? 'Click a chosen answer again to clear it.' : 'Read only.',
  ].filter(Boolean).join(' ');
  document.getElementById('moh-form').innerHTML = cfPaper(form.answers, form.can_edit ? 'edit' : 'read', form.can_edit ? form.filled : []);
  document.getElementById('moh-save').style.display = form.can_edit ? '' : 'none';
}

function cfChanged(target) {
  CF.dirty = true;
  target.classList.remove('cf-filled', 'cf-error');
  if (target.type === 'radio') {
    document.querySelectorAll(`#moh-form input[name="${target.name}"]`).forEach(r => r.closest('label').classList.remove('cf-filled', 'cf-error'));
  }
}

/** A radio answer can be taken back: clicking the chosen one clears it. */
function cfRadioDown(event) {
  const radio = event.target.closest('label.r')?.querySelector('input[type="radio"]:not(:disabled)');
  CF.wasOn = radio?.checked ? radio : null;
}

function cfRadioClick(event) {
  if (event.target.type !== 'radio' || CF.wasOn !== event.target) return;
  event.target.checked = false;
  CF.wasOn = null;
  cfChanged(event.target);
}

function cfAnswers() {
  return Object.fromEntries([...new FormData(document.getElementById('moh-form'))].filter(([, value]) => String(value).trim() !== ''));
}

const cfMayLeave = () => !CF.dirty || confirm('This form has changes that are not saved. Leave without saving?');

function cfSwitchEye(eye) {
  if (eye !== CF.form.eye && cfMayLeave()) cfOpen(CF.form.booking_id, eye);
}

function cfClose() {
  if (!cfMayLeave()) return;
  CF.dirty = false;
  closeModal('modal-cataract-form');
}

async function cfSave() {
  const element = document.getElementById('moh-form');
  element.querySelectorAll('.cf-error').forEach(el => el.classList.remove('cf-error'));
  let ok = false;
  await admBusy(document.getElementById('moh-save'), async () => {
    try {
      const { form } = await KSI.put(`theatre/bookings/${CF.form.booking_id}/cataract-form`, {
        eye: CF.form.eye, answers: cfAnswers(), row_version: CF.form.row_version,
      });
      cfShow(form);
      ok = true;
      showToast('Saved', `MOH Cataract Form of ${form.booking_no}`, 'success');
      if (!document.getElementById('module-theatre-cataract').classList.contains('hidden')) cfLoadList();
    } catch (error) {
      const wrong = Object.entries(error.fields || {}).map(([name, message]) => [element.querySelector(`[name="${CSS.escape(name)}"]`), message]).filter(([el]) => el);
      wrong.forEach(([el, message]) => { el.classList.add('cf-error'); el.title = message; });
      if (wrong.length) {
        wrong[0][0].scrollIntoView({ block: 'center' });
        showToast('Not saved', wrong[0][1], 'error');
      } else {
        KSI.reportError(error, null, 'Not saved');
      }
    }
  });
  return ok;
}

// ─── Printing ─────────────────────────────────────────────────────────────

/** A complete A4 page: 920px of form fits 198mm of paper. */
function cfPrintHtml(answers, title) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${KSI.esc(title)}</title><style>${CF_CSS}
    @page{size:A4 portrait;margin:6mm}body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}.cf-paper{zoom:.8}
    </style></head><body><div class="cf-paper">${cfPaper(answers, 'print')}</div></body></html>`;
}

/** The window opens on the click itself, or the browser would block it as a pop-up. */
function cfPrintWindow() {
  const win = window.open('', '_blank');
  if (!win) showToast('Pop-up blocked', 'Allow pop-ups for this site to print.', 'error');
  return win;
}

/** Long answers make the form taller: shrink it so it always stays on one page (285mm = 1077px). */
function cfFitPage(doc) {
  const paper = doc.querySelector('.cf-paper');
  paper.style.zoom = 1;
  paper.style.zoom = Math.min(0.8, 1045 / paper.offsetHeight);
}

function cfWritePrint(win, answers, title) {
  win.document.write(cfPrintHtml(answers, title));
  win.document.close();
  cfFitPage(win.document);
  win.focus();
  setTimeout(() => win.print(), 400);
}

/** Prints what is saved; changes on screen are saved first so paper and record agree. */
async function cfPrint() {
  const win = cfPrintWindow();
  if (!win) return;
  if (CF.form.can_edit && (CF.dirty || CF.form.filled.length || !CF.form.saved) && !(await cfSave())) {
    win.close();
    return;
  }
  try {
    const { form } = await KSI.post(`theatre/bookings/${CF.form.booking_id}/cataract-form/print`, { eye: CF.form.eye });
    cfWritePrint(win, form.answers, `MOH Cataract Form ${form.booking_no}`);
  } catch (error) {
    win.close();
    KSI.reportError(error, null, 'Cannot print the form');
  }
}

function cfPrintBlank() {
  const win = cfPrintWindow();
  if (win) cfWritePrint(win, {}, 'MOH Cataract Form');
}

// ─── The list of cataract cases ───────────────────────────────────────────

const cfFilterChanged = uiDebounce(() => { CF.page = 1; cfLoadList(); }, 300);

async function cfLoadList() {
  uiTableMessage('moh-tbody', 7, 'Loading cataract cases…');
  try {
    const data = await KSI.get('theatre/cataract-forms', {
      search: document.getElementById('moh-search').value.trim(), state: document.getElementById('moh-state').value, page: CF.page,
    });
    if (!data.cases.length) {
      uiTableMessage('moh-tbody', 7, 'No cataract cases match.');
    } else {
      document.getElementById('moh-tbody').innerHTML = data.cases.map(c => `<tr>
        <td><div style="font-weight:600">${KSI.esc(c.booking_no)}</div></td>
        <td>${uiPatientCell(c.patient)}</td>
        <td>${KSI.esc(c.surgery || 'Procedure')}</td>
        <td>${c.operated_at ? KSI.fmtDate(c.operated_at) : `<span class="muted-note">Booked for ${KSI.fmtDate(c.scheduled_for)}</span>`}</td>
        <td>${uiBadge('theatreStatus', c.status)}</td>
        <td>${c.eyes.map(eye => `<div>${eye === 'right' ? 'Right' : 'Left'}: ${c.saved.includes(eye) ? '<strong style="color:var(--green)">Saved</strong>' : '<span class="muted-note">Not started</span>'}</div>`).join('')}</td>
        <td><div class="row-actions">${c.eyes.map(eye => `<button class="action-btn action-view" type="button" onclick="cfOpen(${c.booking_id}, '${eye}')">Open${c.eyes.length > 1 ? ` ${eye}` : ''}</button>`).join('')}</div></td>
      </tr>`).join('');
    }
    document.getElementById('moh-count').textContent = uiCountText(data.page, data.per_page, data.total, 'cases');
    uiPagination('moh-pagination', data.page, data.per_page, data.total, page => { CF.page = page; cfLoadList(); });
  } catch (error) {
    uiTableMessage('moh-tbody', 7, error.message);
  }
}
