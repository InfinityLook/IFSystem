(function () {
  const STORAGE_KEY = "il_smlouvy_terminy_v1";
  const BIZ_STORAGE_KEY = "il_odvetvi_seznam";
  const KAT_STORAGE_KEY = "il_kartoteka_seznam_v1";

  const STATUS_LABELS = {
    "aktivni": "Aktivní",
    "v-jednani": "V jednání",
    "pozastaveno": "Pozastaveno",
    "ukonceno": "Ukončeno"
  };

  // Prázdný výchozí seznam — smlouvy a termíny si zadáváš sám na webu
  let records = JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
  let urgencyFilter = "all";
  let typeFilter = "all";
  let branchFilter = "all";
  let searchQuery = "";

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getBranches() {
    if (window.PodnikaniModule && typeof window.PodnikaniModule.getBranches === "function") {
      return window.PodnikaniModule.getBranches();
    }
    try {
      const raw = JSON.parse(localStorage.getItem(BIZ_STORAGE_KEY)) || [];
      return raw.map((item) => item.nazev).filter(Boolean);
    } catch {
      return [];
    }
  }

  function getKartotekaNames() {
    try {
      const raw = JSON.parse(localStorage.getItem(KAT_STORAGE_KEY)) || [];
      if (!Array.isArray(raw)) return [];
      return [...new Set(raw.map((item) => item.name).filter(Boolean))];
    } catch {
      return [];
    }
  }

  function getDayDiff(dueDateStr) {
    if (!dueDateStr) return null;
    const due = new Date(`${dueDateStr}T00:00:00`);
    if (Number.isNaN(due.getTime())) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return Math.round((due.getTime() - today.getTime()) / (24 * 60 * 60 * 1000));
  }

  function classifyDue(item) {
    if (!item.dueDate) {
      return { code: "none", label: "Bez termínu", badgeClass: "ctr-due-ok", days: null };
    }
    const diff = getDayDiff(item.dueDate);
    if (diff === null) {
      return { code: "none", label: item.dueDate, badgeClass: "ctr-due-ok", days: null };
    }
    const isClosed = item.status === "ukonceno";
    if (!isClosed && diff < 0) {
      return {
        code: "overdue",
        label: `Po termínu (${Math.abs(diff)} d)`,
        badgeClass: "ctr-due-overdue",
        days: diff
      };
    }
    if (!isClosed && diff <= 14) {
      return {
        code: "soon",
        label: diff === 0 ? "Dnes" : `Za ${diff} d`,
        badgeClass: "ctr-due-soon",
        days: diff
      };
    }
    return {
      code: "ok",
      label: item.dueDate,
      badgeClass: "ctr-due-ok",
      days: diff
    };
  }

  function addDaysToDateStr(dateStr, daysToAdd) {
    const base = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date();
    const valid = Number.isNaN(base.getTime()) ? new Date() : base;
    valid.setDate(valid.getDate() + daysToAdd);
    return valid.toISOString().slice(0, 10);
  }

  function getRecords() {
    return records.slice();
  }

  function getSummary() {
    const total = records.length;
    const active = records.filter(
      (r) => r.status === "aktivni" || r.status === "v-jednani"
    ).length;
    const overdue = records.filter((r) => classifyDue(r).code === "overdue").length;
    const soon = records.filter((r) => classifyDue(r).code === "soon").length;

    return { total, active, overdue, soon };
  }

  function persistAndNotify() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
    render();
    if (window.PortalApp && typeof window.PortalApp.onDataChanged === "function") {
      window.PortalApp.onDataChanged();
    }
  }

  function syncSelects() {
    const branches = getBranches();
    const baseOptions = ["Skupinové", ...branches];
    const usedBranches = records.map((r) => r.branch).filter(Boolean);
    const allOptions = [...new Set([...baseOptions, ...usedBranches])];

    const addSelect = document.getElementById("ctrBranchInput");
    if (addSelect) {
      const prev = addSelect.value;
      addSelect.innerHTML = allOptions
        .map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`)
        .join("");
      if (prev && allOptions.includes(prev)) {
        addSelect.value = prev;
      } else {
        addSelect.value = "Skupinové";
      }
    }

    const filterSelect = document.getElementById("ctrBranchFilter");
    if (filterSelect) {
      filterSelect.innerHTML =
        `<option value="all">Všechna odvětví</option>` +
        allOptions
          .map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`)
          .join("");
      if (branchFilter === "all" || allOptions.includes(branchFilter)) {
        filterSelect.value = branchFilter;
      } else {
        branchFilter = "all";
        filterSelect.value = "all";
      }
    }

    const datalist = document.getElementById("ctrPartySuggestions");
    if (datalist) {
      const katNames = getKartotekaNames();
      const usedParties = records.map((r) => r.party).filter(Boolean);
      const merged = [...new Set([...katNames, ...usedParties])];
      datalist.innerHTML = merged
        .map((name) => `<option value="${escapeHtml(name)}"></option>`)
        .join("");
    }
  }

  function render() {
    const listEl = document.getElementById("ctrList");
    if (!listEl) return;

    syncSelects();

    const summary = getSummary();
    document.getElementById("ctrKpiTotal").textContent = summary.total;
    document.getElementById("ctrKpiSoon").textContent = summary.soon;
    document.getElementById("ctrKpiOverdue").textContent = summary.overdue;
    document.getElementById("ctrKpiActive").textContent = summary.active;

    const filtered = records.filter((r) => {
      const dueInfo = classifyDue(r);
      const urOk =
        urgencyFilter === "all" ||
        (urgencyFilter === "urgent" && (dueInfo.code === "overdue" || dueInfo.code === "soon")) ||
        dueInfo.code === urgencyFilter;
      const tyOk = typeFilter === "all" || r.type === typeFilter;
      const brOk = branchFilter === "all" || r.branch === branchFilter;
      const q = searchQuery.toLowerCase();
      const qOk =
        !q ||
        r.name.toLowerCase().includes(q) ||
        (r.party && r.party.toLowerCase().includes(q)) ||
        (r.type && r.type.toLowerCase().includes(q)) ||
        (r.branch && r.branch.toLowerCase().includes(q)) ||
        (r.note && r.note.toLowerCase().includes(q));
      return urOk && tyOk && brOk && qOk;
    });

    const badgeEl = document.getElementById("ctrCountBadge");
    if (badgeEl) {
      badgeEl.textContent =
        filtered.length === 1 ? "1 záznam" : `${filtered.length} záznamů`;
    }

    if (records.length === 0) {
      listEl.innerHTML = `
        <div class="ctr-empty">
          <p class="muted">Zatím tu nemáš žádné smlouvy ani termíny. Přidej první položku nahoře — blížící se i prošlé termíny se budou automaticky hlídat.</p>
        </div>
      `;
      return;
    }

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="ctr-empty">
          <p class="muted">Zvolenému filtru neodpovídají žádné záznamy.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = filtered
      .map((r) => {
        const dueInfo = classifyDue(r);
        const statusLabel = STATUS_LABELS[r.status] || r.status;
        const metaParts = [];
        if (r.party) metaParts.push(`Subjekt: ${r.party}`);
        if (r.dueDate) metaParts.push(`Datum: ${r.dueDate}`);
        metaParts.push(`Stav: ${statusLabel}`);
        if (r.note) metaParts.push(r.note);

        return `
          <div class="ctr-row" data-id="${r.id}">
            <div class="ctr-main">
              <div class="ctr-title-line">
                <span class="ctr-name">${escapeHtml(r.name)}</span>
                <span class="ctr-due-badge ${dueInfo.badgeClass}">${escapeHtml(dueInfo.label)}</span>
                <span class="ctr-type-badge">${escapeHtml(r.type || "Smlouva")}</span>
                <span class="ctr-branch-badge">${escapeHtml(r.branch || "Skupinové")}</span>
              </div>
              <div class="muted ctr-meta-line">${escapeHtml(metaParts.join(" • "))}</div>
            </div>

            <div class="ctr-controls">
              <button class="btn-sm" data-ctr-shift="${r.id}" data-days="30">+30 dnů</button>
              <button class="btn-sm" data-ctr-shift="${r.id}" data-days="365">+1 rok</button>
              <select class="ctr-status-select" data-ctr-status="${r.id}" aria-label="Změnit stav položky">
                <option value="aktivni" ${r.status === "aktivni" ? "selected" : ""}>Aktivní</option>
                <option value="v-jednani" ${r.status === "v-jednani" ? "selected" : ""}>V jednání</option>
                <option value="pozastaveno" ${r.status === "pozastaveno" ? "selected" : ""}>Pozastaveno</option>
                <option value="ukonceno" ${r.status === "ukonceno" ? "selected" : ""}>Ukončeno</option>
              </select>
              <button class="btn-sm" data-ctr-note="${r.id}">Poznámka</button>
              <button class="btn-sm" data-ctr-del="${r.id}">Smazat</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function bindEvents() {
    const form = document.getElementById("ctrAddForm");
    if (form) {
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const nameEl = document.getElementById("ctrNameInput");
        const typeEl = document.getElementById("ctrTypeInput");
        const branchEl = document.getElementById("ctrBranchInput");
        const partyEl = document.getElementById("ctrPartyInput");
        const dueEl = document.getElementById("ctrDueInput");
        const statusEl = document.getElementById("ctrStatusInput");
        const noteEl = document.getElementById("ctrNoteInput");

        const name = nameEl ? nameEl.value.trim() : "";
        if (!name) return;

        const chosenType = typeEl ? typeEl.value : "Smlouva";
        const chosenBranch = branchEl ? branchEl.value : "Skupinové";
        const chosenStatus = statusEl ? statusEl.value : "aktivni";

        records.unshift({
          id: Date.now(),
          name,
          type: chosenType,
          branch: chosenBranch,
          party: partyEl ? partyEl.value.trim() : "",
          dueDate: dueEl ? dueEl.value : "",
          status: chosenStatus,
          note: noteEl ? noteEl.value.trim() : ""
        });

        form.reset();
        if (typeEl) typeEl.value = chosenType;
        if (branchEl) branchEl.value = chosenBranch;
        if (statusEl) statusEl.value = chosenStatus;
        if (nameEl) nameEl.focus();

        persistAndNotify();
      });
    }

    document.getElementById("ctrUrgencyFilter")?.addEventListener("change", (e) => {
      urgencyFilter = e.target.value;
      render();
    });

    document.getElementById("ctrTypeFilter")?.addEventListener("change", (e) => {
      typeFilter = e.target.value;
      render();
    });

    document.getElementById("ctrBranchFilter")?.addEventListener("change", (e) => {
      branchFilter = e.target.value;
      render();
    });

    document.getElementById("ctrSearch")?.addEventListener("input", (e) => {
      searchQuery = e.target.value.trim();
      render();
    });

    const listEl = document.getElementById("ctrList");
    if (listEl) {
      listEl.addEventListener("click", (e) => {
        const shiftBtn = e.target.closest("[data-ctr-shift]");
        if (shiftBtn) {
          const id = Number(shiftBtn.dataset.ctrShift);
          const days = Number(shiftBtn.dataset.days) || 30;
          records = records.map((r) => {
            if (r.id !== id) return r;
            return {
              ...r,
              dueDate: addDaysToDateStr(r.dueDate, days),
              status: r.status === "ukonceno" ? "aktivni" : r.status
            };
          });
          persistAndNotify();
          return;
        }

        const noteBtn = e.target.closest("[data-ctr-note]");
        if (noteBtn) {
          const id = Number(noteBtn.dataset.ctrNote);
          const target = records.find((r) => r.id === id);
          if (!target) return;
          const updated = window.prompt("Poznámka ke smlouvě / termínu:", target.note || "");
          if (updated === null) return;
          records = records.map((r) =>
            r.id === id ? { ...r, note: updated.trim() } : r
          );
          persistAndNotify();
          return;
        }

        const delBtn = e.target.closest("[data-ctr-del]");
        if (delBtn) {
          const id = Number(delBtn.dataset.ctrDel);
          records = records.filter((r) => r.id !== id);
          persistAndNotify();
        }
      });

      listEl.addEventListener("change", (e) => {
        const stSel = e.target.closest("[data-ctr-status]");
        if (!stSel) return;
        const id = Number(stSel.dataset.ctrStatus);
        const nextStatus = stSel.value;
        records = records.map((r) =>
          r.id === id ? { ...r, status: nextStatus } : r
        );
        persistAndNotify();
      });
    }
  }

  bindEvents();
  render();

  window.SmlouvyModule = {
    render,
    getRecords,
    getSummary,
    classifyDue
  };
})();
