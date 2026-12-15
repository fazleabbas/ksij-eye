'use strict';
// ─── NURSING INTERACTION ──────────────────────────────────────────────────
// What the nurses did for a patient: irrigation, subconjunctival injection, IM medication.
// No charge. The list shows today's patients; a search also finds anyone else registered.

const NU = { patients: [], others: [], patient: null, entries: [], editing: null, wired: false, call: 0 };

async function nuOpen() {
  if (!NU.wired) {
    NU.wired = true;
    document.getElementById('nu-search').addEventListener('input', uiDebounce(nuLoad, 300));
  }
  if (!NU.patient) nuRenderPanel();
  await nuLoad();
}

async function nuLoad() {
  const call = ++NU.call;
  const search = document.getElementById('nu-search').value.trim();
  try {
    const { patients } = await KSI.get('nursing/patients', { search }, { trackActivity: false });
    let others = [];
    if (search.length >= 2 && KSI.can('patients.view')) {
      const found = await KSI.get('patients', { search, per_page: 8 });
      others = found.patients.filter(p => !patients.some(t => t.patient.id === p.id));
    }
    if (call !== NU.call) return;
    NU.patients = patients;
    NU.others = others;
    nuRenderList();
  } catch (error) {
    if (call === NU.call) document.getElementById('nu-list').innerHTML = `<div class="cl-queue-empty">${KSI.esc(error.message)}</div>`;
  }
}

function nuRenderList() {
  document.getElementById('nu-count').textContent = `${NU.patients.length} patient${NU.patients.length === 1 ? '' : 's'}`;
  const row = (p, meta) => `<div class="diag-report-queue-item ${NU.patient?.id === p.id ? 'selected' : ''}" onclick="nuSelect(${p.id})">
      <div class="diag-report-queue-patient">${KSI.esc(p.full_name)}${uiGlaucomaTag(p)}</div>
      <div class="muted-note">${KSI.esc(p.reg_no)}${meta}</div></div>`;
  const today = NU.patients.map(t => row(t.patient, ` · ${KSI.esc(t.visit_no)}${t.entries ? ` · <strong>${t.entries} today</strong>` : ''}`)).join('');
  const others = NU.others.length
    ? `<div class="hist-field-lbl" style="padding:12px 16px 4px">Not visiting today</div>${NU.others.map(p => row(p, '')).join('')}` : '';
  document.getElementById('nu-list').innerHTML = today + others || '<div class="cl-queue-empty">No patients found.</div>';
}

async function nuSelect(patientId) {
  if (nuTyped() && !confirm('What you typed has not been saved. Leave it?')) return;
  const patient = NU.patients.find(t => t.patient.id === patientId)?.patient || NU.others.find(p => p.id === patientId);
  if (!patient) return;
  try {
    const { interactions } = await KSI.get(`nursing/patients/${patientId}`);
    NU.patient = patient;
    NU.entries = interactions;
    NU.editing = null;
    nuRenderList();
    nuRenderPanel();
  } catch (error) {
    showToast('Cannot open the patient', error.message, 'error');
  }
}

function nuValues() {
  return Object.fromEntries(CL_NURSING_FIELDS.map(([field]) => [field, document.getElementById(`nu-${field}`)?.value.trim() || '']));
}

/** Something in the boxes is not saved yet. */
function nuTyped() {
  if (!document.getElementById('nu-form')) return false;
  return Object.entries(nuValues()).some(([field, text]) => text !== (NU.editing?.[field] || ''));
}

function nuRenderPanel() {
  const panel = document.getElementById('nu-panel');
  if (!NU.patient) {
    panel.innerHTML = '<div class="card"><div class="cl-queue-empty">Choose a patient from the list.</div></div>';
    return;
  }
  const form = KSI.can('nursing.record') ? `<form id="nu-form" class="card nu-card" novalidate onsubmit="event.preventDefault()">
      <div class="card-title">${NU.editing ? `Correct the entry of ${KSI.fmtDateTime(NU.editing.created_at)}` : 'New entry'}</div>
      ${CL_NURSING_FIELDS.map(([field, label]) => `<div class="form-group" data-field="${field}">
        <label class="form-label" for="nu-${field}">${label}</label>
        <textarea class="clinical-textarea" id="nu-${field}" rows="3" maxlength="2000">${KSI.esc(NU.editing?.[field] || '')}</textarea></div>`).join('')}
      <div class="nu-actions">
        ${NU.editing ? '<button type="button" class="btn btn-secondary" onclick="nuEdit(null)">Cancel</button>' : ''}
        <button type="button" class="btn btn-primary" id="nu-save" onclick="nuSave(this)">${NU.editing ? 'Save correction' : 'Save'}</button></div>
    </form>` : '';
  panel.innerHTML = `${uiPatientCard(NU.patient)}${form}
    <div class="card nu-card" id="nu-entries"><div class="card-title">Entries so far</div>
      ${NU.entries.length ? NU.entries.map(e => clNursingEntry(e, e.correctable_until
        ? `<button type="button" class="link-btn" onclick="nuEdit(${e.id})">Correct</button>` : '')).join('') : '<div class="muted-note">Nothing recorded yet.</div>'}</div>`;
}

function nuEdit(id) {
  if (nuTyped() && !confirm('What you typed has not been saved. Leave it?')) return;
  NU.editing = NU.entries.find(e => e.id === id) || null;
  nuRenderPanel();
  document.getElementById('nu-form').scrollIntoView({ block: 'nearest' });
}

async function nuSave(button) {
  const form = document.getElementById('nu-form');
  KSI.clearFieldErrors(form);
  await admBusy(button, async () => {
    try {
      const body = nuValues();
      const { interaction } = NU.editing
        ? await KSI.put(`nursing/interactions/${NU.editing.id}`, { ...body, row_version: NU.editing.row_version })
        : await KSI.post('nursing/interactions', { ...body, patient_id: NU.patient.id });
      NU.entries = [interaction, ...NU.entries.filter(e => e.id !== interaction.id)].sort((a, b) => b.created_at.localeCompare(a.created_at));
      NU.editing = null;
      showToast('Saved', KSI.esc(NU.patient.full_name), 'success');
      nuRenderPanel();
      nuLoad();
    } catch (error) {
      KSI.reportError(error, form, 'Not saved');
    }
  });
}
