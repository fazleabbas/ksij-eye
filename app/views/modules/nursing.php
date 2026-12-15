<?php defined('KSI_APP') || exit; ?>
    <!-- ══ MODULE: NURSING INTERACTION ══════════════════════════════════ -->
    <div id="module-nursing" class="hidden">
      <div class="page-header">
        <div>
          <div class="page-title">Nursing Interaction</div>
          <div class="page-breadcrumb">
            <span>Clinical</span>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
            <span class="crumb-active">Nursing Interaction</span>
          </div>
        </div>
      </div>
      <div class="section-padding" style="padding-top:14px">
        <div class="nu-layout">
          <div class="card th-queue-panel">
            <div class="card-head">
              <div class="card-title">Patients today</div>
              <span class="table-count" id="nu-count">0 patients</span>
            </div>
            <div class="filters-bar filters-bar-stacked">
              <div class="search-wrap">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                <input type="text" class="search-input" id="nu-search" placeholder="Name, phone or file number…" maxlength="80" autocomplete="off">
              </div>
            </div>
            <div id="nu-list" class="th-queue"></div>
          </div>
          <div id="nu-panel"></div>
        </div>
      </div>
    </div>
