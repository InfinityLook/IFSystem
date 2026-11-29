(function () {
  const STORAGE_KEY = "il_pracovni_plocha_v1";
  const BIZ_STORAGE_KEY = "il_odvetvi_seznam";

  const NODE_COLORS = [
    "#3b82f6",
    "#10b981",
    "#f59e0b",
    "#ef4444",
    "#8b5cf6",
    "#06b6d4",
    "#ec4899"
  ];

  const NOTE_COLORS = [
    "#fef08a",
    "#bbf7d0",
    "#bae6fd",
    "#fbcfe8",
    "#fed7aa",
    "#e9d5ff"
  ];

  const QUICK_PHRASES = [
    "Schválit",
    "Prověřit",
    "Rozvoz",
    "E-shop",
    "Obaly",
    "Urgentní"
  ];

  let state = loadState();
  let activeColor = NODE_COLORS[0];
  let activeNoteColor = NOTE_COLORS[0];
  let selectedItem = null; // { kind: "node" | "note", id: number }
  let pan = { x: 0, y: 0 };
  let zoom = 1;

  // Myš / dotyk
  let dragCtx = null;
  let drawingSketch = false;
  let lastSketchPt = null;

  // Kamera, adaptivní vyhlazování, kalibrace, gesta & pojistky
  let camEnabled = false;
  let farMode = true;
  let gesturesLocked = false;
  let airDrawMode = false;
  let dwellEnabled = true;
  let radialOpen = false;
  let radialPos = { x: 420, y: 260 };

  let camStream = null;
  let camRafId = null;
  let handLandmarker = null;
  let lastVideoTime = -1;

  let smoothHand = { x: 0.5, y: 0.5, init: false };
  let calibration = {
    minX: 0.12,
    maxX: 0.88,
    minY: 0.12,
    maxY: 0.88,
    step: 0 // 0 = nekalibruje se, 1 = čeká na levý horní roh, 2 = čeká na pravý dolní roh
  };

  let pinchState = {
    active: false,
    lostFrames: 0,
    grabbed: null // { kind: "node" | "note", id: number, offsetX: number, offsetY: number }
  };

  let handPanAnchor = null;
  let twoHandZoomAnchor = null;
  let airStrokeActive = false;
  let lastGestureActionAt = 0;

  let dwellCtx = {
    key: null,
    startedAt: 0,
    triggered: false
  };

  // Hlasové diktování
  let recognition = null;
  let isDictating = false;

  function loadState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (parsed && typeof parsed === "object") {
        return {
          nodes: Array.isArray(parsed.nodes) ? parsed.nodes : [],
          notes: Array.isArray(parsed.notes) ? parsed.notes : []
        };
      }
    } catch {
      // ign.
    }
    return { nodes: [], notes: [] };
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    renderCanvas();
    renderInspector();
    if (window.PortalApp && typeof window.PortalApp.onDataChanged === "function") {
      window.PortalApp.onDataChanged();
    }
  }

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

  function syncBranchSelects() {
    const branches = getBranches();
    const opts = ["Skupinové", ...branches];
    const sel = document.getElementById("wsBranchSelect");
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = opts
      .map((b) => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`)
      .join("");
    sel.value = prev && opts.includes(prev) ? prev : "Skupinové";
  }

  function getSelectedObject() {
    if (!selectedItem) return null;
    if (selectedItem.kind === "node") {
      return state.nodes.find((n) => n.id === selectedItem.id) || null;
    }
    if (selectedItem.kind === "note") {
      return state.notes.find((nt) => nt.id === selectedItem.id) || null;
    }
    return null;
  }

  function createNode(title, parentId = null, x = null, y = null) {
    const branch = document.getElementById("wsBranchSelect")?.value || "Skupinové";
    const parent = parentId ? state.nodes.find((n) => n.id === parentId) : null;

    const targetX =
      typeof x === "number"
        ? x
        : parent
        ? parent.x + 250
        : Math.max(120, Math.round((-pan.x + 260) / zoom));
    const targetY =
      typeof y === "number"
        ? y
        : parent
        ? parent.y + (Math.random() * 140 - 70)
        : Math.max(120, Math.round((-pan.y + 180) / zoom));

    const newNode = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      title: (title || "Nový uzel").trim(),
      parentId: parent ? parent.id : null,
      branch,
      color: activeColor,
      x: Math.round(targetX),
      y: Math.round(targetY)
    };

    state.nodes.push(newNode);
    selectedItem = { kind: "node", id: newNode.id };
    saveState();
  }

  function createNote(text, attachToNodeId = null, x = null, y = null) {
    const branch = document.getElementById("wsBranchSelect")?.value || "Skupinové";
    const anchorNode = attachToNodeId
      ? state.nodes.find((n) => n.id === attachToNodeId)
      : null;

    const targetX =
      typeof x === "number"
        ? x
        : anchorNode
        ? anchorNode.x + 40
        : Math.max(120, Math.round((-pan.x + 340) / zoom));
    const targetY =
      typeof y === "number"
        ? y
        : anchorNode
        ? anchorNode.y + 85
        : Math.max(120, Math.round((-pan.y + 220) / zoom));

    const newNote = {
      id: Date.now() + Math.floor(Math.random() * 1000),
      text: (text || "Nový lístek s poznámkou").trim(),
      branch,
      color: activeNoteColor,
      pinnedNodeId: anchorNode ? anchorNode.id : null,
      offsetX: anchorNode ? Math.round(targetX - anchorNode.x) : 0,
      offsetY: anchorNode ? Math.round(targetY - anchorNode.y) : 0,
      sketchData: "",
      x: Math.round(targetX),
      y: Math.round(targetY)
    };

    state.notes.push(newNote);
    selectedItem = { kind: "note", id: newNote.id };
    saveState();
  }

  function cycleSelectedColor() {
    const obj = getSelectedObject();
    if (!obj || !selectedItem) return;

    if (selectedItem.kind === "node") {
      const idx = NODE_COLORS.indexOf(obj.color);
      const next = NODE_COLORS[(idx + 1) % NODE_COLORS.length];
      obj.color = next;
      activeColor = next;
    } else {
      const idx = NOTE_COLORS.indexOf(obj.color);
      const next = NOTE_COLORS[(idx + 1) % NOTE_COLORS.length];
      obj.color = next;
      activeNoteColor = next;
    }
    renderPalette();
    saveState();
  }

  function deleteSelected() {
    if (!selectedItem) return;
    if (selectedItem.kind === "node") {
      const id = selectedItem.id;
      state.nodes = state.nodes
        .filter((n) => n.id !== id)
        .map((n) => (n.parentId === id ? { ...n, parentId: null } : n));
      state.notes = state.notes.map((nt) =>
        nt.pinnedNodeId === id ? { ...nt, pinnedNodeId: null } : nt
      );
    } else if (selectedItem.kind === "note") {
      state.notes = state.notes.filter((nt) => nt.id !== selectedItem.id);
    }
    selectedItem = null;
    saveState();
  }

  function applyWorldTransform() {
    const world = document.getElementById("wsWorld");
    if (!world) return;
    world.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
  }

  function renderLinksSvg() {
    const svg = document.getElementById("wsLinksSvg");
    if (!svg) return;

    const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
    const paths = [];

    state.nodes.forEach((n) => {
      if (!n.parentId) return;
      const parent = nodeMap.get(n.parentId);
      if (!parent) return;

      const x1 = parent.x + 150;
      const y1 = parent.y + 28;
      const x2 = n.x + 10;
      const y2 = n.y + 28;
      const cx = (x1 + x2) / 2;

      paths.push(
        `<path d="M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}" fill="none" stroke="${escapeHtml(
          n.color || "#3b82f6"
        )}" stroke-width="3" opacity="0.72" />`
      );
    });

    state.notes.forEach((nt) => {
      if (!nt.pinnedNodeId) return;
      const anchor = nodeMap.get(nt.pinnedNodeId);
      if (!anchor) return;
      const x1 = anchor.x + 75;
      const y1 = anchor.y + 42;
      const x2 = nt.x + 105;
      const y2 = nt.y + 12;

      paths.push(
        `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(148,163,184,0.65)" stroke-width="2" stroke-dasharray="5 4" />`
      );
    });

    svg.innerHTML = paths.join("");
  }

  function renderCanvas() {
    const world = document.getElementById("wsWorld");
    const emptyEl = document.getElementById("wsEmptyOverlay");
    if (!world) return;

    syncBranchSelects();
    applyWorldTransform();
    renderLinksSvg();

    if (emptyEl) {
      emptyEl.classList.toggle("hidden", state.nodes.length > 0 || state.notes.length > 0);
    }

    world.querySelectorAll(".ws-node, .ws-note").forEach((el) => el.remove());

    state.nodes.forEach((n) => {
      const el = document.createElement("div");
      const isSel = selectedItem && selectedItem.kind === "node" && selectedItem.id === n.id;
      el.className = `ws-node${isSel ? " selected" : ""}`;
      el.style.left = `${n.x}px`;
      el.style.top = `${n.y}px`;
      el.style.setProperty("--node-color", n.color || "#3b82f6");
      el.dataset.nodeId = String(n.id);

      el.innerHTML = `
        <div class="ws-node-head">
          <span class="ws-node-swatch"></span>
          <div class="ws-node-title">${escapeHtml(n.title)}</div>
        </div>
        <div class="ws-node-meta">${escapeHtml(n.branch || "Skupinové")}</div>
      `;
      world.appendChild(el);
    });

    state.notes.forEach((nt) => {
      const el = document.createElement("div");
      const isSel = selectedItem && selectedItem.kind === "note" && selectedItem.id === nt.id;
      el.className = `ws-note${isSel ? " selected" : ""}`;
      el.style.left = `${nt.x}px`;
      el.style.top = `${nt.y}px`;
      el.style.setProperty("--note-bg", nt.color || "#fef08a");
      el.dataset.noteId = String(nt.id);

      const pinLabel = nt.pinnedNodeId ? "Připnutý k uzlu" : "Volný lístek";
      el.innerHTML = `
        <div class="ws-note-top">
          <span>${escapeHtml(pinLabel)}</span>
          <span>${escapeHtml(nt.branch || "Skupinové")}</span>
        </div>
        <div class="ws-note-text">${escapeHtml(nt.text)}</div>
        ${
          nt.sketchData
            ? `<img class="ws-note-sketch" src="${nt.sketchData}" alt="Náčrt lístku" />`
            : ""
        }
      `;
      world.appendChild(el);
    });

    renderRadialMenu();
  }

  function renderRadialMenu() {
    const wrap = document.getElementById("wsCanvasWrap");
    if (!wrap) return;
    wrap.querySelector(".ws-radial-menu")?.remove();
    if (!radialOpen) return;

    const menu = document.createElement("div");
    menu.className = "ws-radial-menu";
    menu.style.left = `${radialPos.x}px`;
    menu.style.top = `${radialPos.y}px`;
    menu.innerHTML = `
      <button type="button" class="ws-radial-btn" data-radial-act="node">+ Uzel</button>
      <button type="button" class="ws-radial-btn" data-radial-act="note">+ Lístek</button>
      <button type="button" class="ws-radial-btn" data-radial-act="color">Barva</button>
      <button type="button" class="ws-radial-btn" data-radial-act="delete">Smazat</button>
    `;

    menu.querySelectorAll("[data-radial-act]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        runRadialAction(btn.dataset.radialAct);
      });
    });

    wrap.appendChild(menu);
  }

  function runRadialAction(act) {
    const wx = Math.round((radialPos.x - pan.x) / zoom);
    const wy = Math.round((radialPos.y - pan.y) / zoom);
    if (act === "node") {
      const parentId = selectedItem?.kind === "node" ? selectedItem.id : null;
      createNode("Nový uzel", parentId, wx, wy);
    } else if (act === "note") {
      const pinId = selectedItem?.kind === "node" ? selectedItem.id : null;
      createNote("Nový lístek", pinId, wx, wy);
    } else if (act === "color") {
      cycleSelectedColor();
    } else if (act === "delete") {
      deleteSelected();
    }
    radialOpen = false;
    renderCanvas();
  }

  function renderPalette() {
    const nodePal = document.getElementById("wsNodePalette");
    if (nodePal) {
      nodePal.innerHTML = NODE_COLORS.map(
        (c) =>
          `<button type="button" class="ws-color-dot${
            c === activeColor ? " active" : ""
          }" data-ws-node-color="${c}" style="background:${c}" title="Barva uzlu"></button>`
      ).join("");
    }

    const notePal = document.getElementById("wsNotePalette");
    if (notePal) {
      notePal.innerHTML = NOTE_COLORS.map(
        (c) =>
          `<button type="button" class="ws-color-dot${
            c === activeNoteColor ? " active" : ""
          }" data-ws-note-color="${c}" style="background:${c}" title="Barva lístku"></button>`
      ).join("");
    }
  }

  function drawSketchIntoCanvas(dataUrl) {
    const pad = document.getElementById("wsSketchPad");
    if (!pad) return;
    const ctx = pad.getContext("2d");
    ctx.clearRect(0, 0, pad.width, pad.height);
    if (!dataUrl) return;
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0, pad.width, pad.height);
    };
    img.src = dataUrl;
  }

  function appendAirStrokeToNote(noteObj, prevWorldPt, currWorldPt) {
    if (!noteObj) return;
    const pad = document.getElementById("wsSketchPad");
    const w = pad ? pad.width : 276;
    const h = pad ? pad.height : 140;

    const baseCanvas = document.createElement("canvas");
    baseCanvas.width = w;
    baseCanvas.height = h;
    const ctx = baseCanvas.getContext("2d");
    ctx.strokeStyle = "#111827";
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";

    const toLocal = (pt) => ({
      x: Math.max(4, Math.min(w - 4, ((pt.x - noteObj.x) / 215) * w)),
      y: Math.max(4, Math.min(h - 4, ((pt.y - noteObj.y) / 130) * h))
    });

    const p1 = toLocal(prevWorldPt);
    const p2 = toLocal(currWorldPt);

    const finalize = () => {
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      noteObj.sketchData = baseCanvas.toDataURL("image/png");
      renderCanvas();
      drawSketchIntoCanvas(noteObj.sketchData);
    };

    if (noteObj.sketchData) {
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, w, h);
        finalize();
      };
      img.src = noteObj.sketchData;
    } else {
      finalize();
    }
  }

  function renderInspector() {
    const body = document.getElementById("wsInspectorBody");
    if (!body) return;

    const obj = getSelectedObject();
    if (!obj || !selectedItem) {
      body.innerHTML = `
        <p class="muted" style="font-size:0.84rem">
          Vyber kliknutím nebo gestem <strong>uzel mind mapy</strong> či <strong>lístek</strong> na ploše pro úpravu textu, barvy, připnutí, diktování nebo náčrtu.
        </p>
      `;
      return;
    }

    if (selectedItem.kind === "node") {
      body.innerHTML = `
        <div class="form-group" style="margin-bottom:0">
          <label for="wsInspNodeTitle">Název uzlu</label>
          <input id="wsInspNodeTitle" type="text" value="${escapeHtml(obj.title)}" />
        </div>

        <div class="form-group" style="margin-bottom:0">
          <label>Barva uzlu / větve</label>
          <div class="ws-palette">
            ${NODE_COLORS.map(
              (c) =>
                `<button type="button" class="ws-color-dot${
                  obj.color === c ? " active" : ""
                }" data-insp-node-color="${c}" style="background:${c}"></button>`
            ).join("")}
          </div>
        </div>

        <div class="ws-quick-tags">
          <button type="button" class="btn-sm" id="wsInspAddChild">+ Poduzel</button>
          <button type="button" class="btn-sm" id="wsInspPinNote">+ Připnout lístek</button>
          <button type="button" class="btn-sm" id="wsInspDelete">Smazat</button>
        </div>
      `;

      document.getElementById("wsInspNodeTitle")?.addEventListener("input", (e) => {
        obj.title = e.target.value;
        saveState();
      });

      body.querySelectorAll("[data-insp-node-color]").forEach((btn) => {
        btn.addEventListener("click", () => {
          obj.color = btn.dataset.inspNodeColor;
          activeColor = obj.color;
          renderPalette();
          saveState();
        });
      });

      document.getElementById("wsInspAddChild")?.addEventListener("click", () => {
        createNode("Nový poduzel", obj.id, obj.x + 240, obj.y);
      });

      document.getElementById("wsInspPinNote")?.addEventListener("click", () => {
        createNote("Poznámka k uzlu", obj.id, obj.x + 30, obj.y + 82);
      });

      document.getElementById("wsInspDelete")?.addEventListener("click", deleteSelected);
      return;
    }

    const nodeChoices = [
      `<option value="">Volný lístek</option>`,
      ...state.nodes.map(
        (n) =>
          `<option value="${n.id}" ${
            Number(obj.pinnedNodeId) === n.id ? "selected" : ""
          }>Připnutý: ${escapeHtml(n.title)}</option>`
      )
    ].join("");

    body.innerHTML = `
      <div class="form-group" style="margin-bottom:0">
        <label for="wsInspNoteText">Text lístku</label>
        <textarea id="wsInspNoteText" rows="3" style="width:100%;padding:0.5rem;border-radius:8px;border:1px solid var(--border);background:var(--surface-alt);color:var(--text);font-size:0.84rem">${escapeHtml(
          obj.text
        )}</textarea>
      </div>

      <div class="ws-quick-tags">
        ${QUICK_PHRASES.map(
          (ph) =>
            `<button type="button" class="btn-sm" data-ws-phrase="${escapeHtml(
              ph
            )}">+ ${escapeHtml(ph)}</button>`
        ).join("")}
        <button type="button" class="btn-sm" id="wsDictateBtn">${
          isDictating ? "Stop diktování" : "Diktovat hlasem"
        }</button>
        <button type="button" class="btn-sm" id="wsAirDrawToggle">${
          airDrawMode ? "Kreslení rukou: ZAP" : "Kreslení rukou: VYP"
        }</button>
      </div>

      <div class="form-group" style="margin-bottom:0">
        <label>Barva lístku</label>
        <div class="ws-palette">
          ${NOTE_COLORS.map(
            (c) =>
              `<button type="button" class="ws-color-dot${
                obj.color === c ? " active" : ""
              }" data-insp-note-color="${c}" style="background:${c}"></button>`
          ).join("")}
        </div>
      </div>

      <div class="form-group" style="margin-bottom:0">
        <label for="wsInspPinSelect">Ukotvení na ploše</label>
        <select id="wsInspPinSelect" class="ws-select-sm" style="width:100%">${nodeChoices}</select>
      </div>

      <div class="form-group" style="margin-bottom:0">
        <label>Náčrt / kresba do lístku</label>
        <canvas id="wsSketchPad" class="ws-sketch-pad" width="286" height="140"></canvas>
        <div class="ws-quick-tags" style="margin-top:0.35rem">
          <button type="button" class="btn-sm" id="wsClearSketchBtn">Smazat náčrt</button>
          <button type="button" class="btn-sm" id="wsInspDelete">Smazat lístek</button>
        </div>
      </div>
    `;

    drawSketchIntoCanvas(obj.sketchData || "");

    document.getElementById("wsInspNoteText")?.addEventListener("input", (e) => {
      obj.text = e.target.value;
      saveState();
    });

    body.querySelectorAll("[data-ws-phrase]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const phrase = btn.dataset.wsPhrase;
        obj.text = obj.text ? `${obj.text} • ${phrase}` : phrase;
        saveState();
      });
    });

    document.getElementById("wsDictateBtn")?.addEventListener("click", () => {
      toggleVoiceDictation((transcript) => {
        obj.text = obj.text ? `${obj.text} ${transcript}` : transcript;
        saveState();
      });
    });

    document.getElementById("wsAirDrawToggle")?.addEventListener("click", () => {
      airDrawMode = !airDrawMode;
      renderInspector();
    });

    body.querySelectorAll("[data-insp-note-color]").forEach((btn) => {
      btn.addEventListener("click", () => {
        obj.color = btn.dataset.inspNoteColor;
        activeNoteColor = obj.color;
        renderPalette();
        saveState();
      });
    });

    document.getElementById("wsInspPinSelect")?.addEventListener("change", (e) => {
      const val = e.target.value ? Number(e.target.value) : null;
      obj.pinnedNodeId = val;
      if (val) {
        const anchor = state.nodes.find((n) => n.id === val);
        if (anchor) {
          obj.offsetX = obj.x - anchor.x;
          obj.offsetY = obj.y - anchor.y;
        }
      }
      saveState();
    });

    const pad = document.getElementById("wsSketchPad");
    if (pad) {
      const ctx = pad.getContext("2d");
      ctx.strokeStyle = "#111827";
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";

      const ptFromEvent = (ev) => {
        const rect = pad.getBoundingClientRect();
        return {
          x: ((ev.clientX - rect.left) / rect.width) * pad.width,
          y: ((ev.clientY - rect.top) / rect.height) * pad.height
        };
      };

      pad.addEventListener("pointerdown", (ev) => {
        drawingSketch = true;
        lastSketchPt = ptFromEvent(ev);
      });

      pad.addEventListener("pointermove", (ev) => {
        if (!drawingSketch || !lastSketchPt) return;
        const p = ptFromEvent(ev);
        ctx.beginPath();
        ctx.moveTo(lastSketchPt.x, lastSketchPt.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        lastSketchPt = p;
      });

      const finishStroke = () => {
        if (!drawingSketch) return;
        drawingSketch = false;
        lastSketchPt = null;
        obj.sketchData = pad.toDataURL("image/png");
        saveState();
      };

      pad.addEventListener("pointerup", finishStroke);
      pad.addEventListener("pointerleave", finishStroke);
    }

    document.getElementById("wsClearSketchBtn")?.addEventListener("click", () => {
      obj.sketchData = "";
      saveState();
    });

    document.getElementById("wsInspDelete")?.addEventListener("click", deleteSelected);
  }

  function toggleVoiceDictation(onResult) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      window.alert("Tento prohlížeč nepodporuje hlasové diktování.");
      return;
    }

    if (isDictating && recognition) {
      recognition.stop();
      isDictating = false;
      renderInspector();
      return;
    }

    recognition = new SpeechRec();
    recognition.lang = "cs-CZ";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    isDictating = true;
    renderInspector();

    recognition.onresult = (ev) => {
      const txt = ev.results?.[0]?.[0]?.transcript?.trim();
      if (txt && typeof onResult === "function") {
        onResult(txt);
      }
    };

    recognition.onend = () => {
      isDictating = false;
      renderInspector();
    };

    recognition.onerror = () => {
      isDictating = false;
      renderInspector();
    };

    recognition.start();
  }

  // --- Kamera & pokročilé ovládání rukama na dálku ---
  function setCamBadge(text, mode) {
    const el = document.getElementById("wsCamStatus");
    if (!el) return;
    el.textContent = text;
    el.className = "ws-cam-status";
    if (mode === "active") el.classList.add("is-active");
    if (mode === "locked") el.classList.add("is-locked");
    if (mode === "error") el.classList.add("is-error");
  }

  function estimateHandScale(lm) {
    const wrist = lm[0];
    const midMcp = lm[9];
    return Math.max(0.03, Math.hypot(wrist.x - midMcp.x, wrist.y - midMcp.y));
  }

  function mapHandToCanvas(nx, ny, handScale) {
    const mirroredX = 1 - nx;

    // Kalibrovaný rozsah nebo adaptivní výřez pro vzdálenost 1,5 - 3 m
    const spanX = Math.max(0.2, calibration.maxX - calibration.minX);
    const spanY = Math.max(0.2, calibration.maxY - calibration.minY);
    let normX = (mirroredX - calibration.minX) / spanX;
    let normY = (ny - calibration.minY) / spanY;

    // Menší ruka v obraze = větší vzdálenost -> mírně zvýšíme citlivost
    const distBoost = farMode ? (handScale < 0.085 ? 1.25 : 1.05) : 0.9;
    normX = 0.5 + (normX - 0.5) * distBoost;
    normY = 0.5 + (normY - 0.5) * distBoost;

    const clampedX = Math.max(0.02, Math.min(0.98, normX));
    const clampedY = Math.max(0.02, Math.min(0.98, normY));

    const wrap = document.getElementById("wsCanvasWrap");
    if (!wrap) return { screenX: 0, screenY: 0, worldX: 0, worldY: 0 };
    const rect = wrap.getBoundingClientRect();

    const targetX = clampedX * rect.width;
    const targetY = clampedY * rect.height;

    if (!smoothHand.init) {
      smoothHand = { x: targetX, y: targetY, init: true };
    } else {
      const dist = Math.hypot(targetX - smoothHand.x, targetY - smoothHand.y);
      // Dead-zone (klidová zóna 7 px) proti mikrotřesu při míření
      if (dist > 7) {
        const alpha = dist > 38 ? 0.36 : 0.16;
        smoothHand.x = smoothHand.x + (targetX - smoothHand.x) * alpha;
        smoothHand.y = smoothHand.y + (targetY - smoothHand.y) * alpha;
      }
    }

    let screenX = smoothHand.x;
    let screenY = smoothHand.y;

    // Magnetické přichytávání k blízkému uzlu nebo lístku
    const snapRadius = farMode ? 36 : 26;
    let snappedHit = null;
    let bestDist = snapRadius;

    state.notes.forEach((nt) => {
      const cx = nt.x * zoom + pan.x + 107 * zoom;
      const cy = nt.y * zoom + pan.y + 62 * zoom;
      const d = Math.hypot(screenX - cx, screenY - cy);
      if (d < bestDist) {
        bestDist = d;
        snappedHit = { kind: "note", item: nt, cx, cy };
      }
    });

    state.nodes.forEach((n) => {
      const cx = n.x * zoom + pan.x + 95 * zoom;
      const cy = n.y * zoom + pan.y + 34 * zoom;
      const d = Math.hypot(screenX - cx, screenY - cy);
      if (d < bestDist) {
        bestDist = d;
        snappedHit = { kind: "node", item: n, cx, cy };
      }
    });

    document.querySelectorAll(".ws-node.magnet-target, .ws-note.magnet-target").forEach((el) => {
      el.classList.remove("magnet-target");
    });

    if (snappedHit && !pinchState.grabbed) {
      screenX = screenX + (snappedHit.cx - screenX) * 0.45;
      screenY = screenY + (snappedHit.cy - screenY) * 0.45;
      const selector =
        snappedHit.kind === "node"
          ? `.ws-node[data-node-id="${snappedHit.item.id}"]`
          : `.ws-note[data-note-id="${snappedHit.item.id}"]`;
      document.querySelector(selector)?.classList.add("magnet-target");
    }

    const worldX = (screenX - pan.x) / zoom;
    const worldY = (screenY - pan.y) / zoom;
    return { screenX, screenY, worldX, worldY, snappedHit };
  }

  function detectHandGesture(lm) {
    const thumbTip = lm[4];
    const thumbIp = lm[3];
    const indexTip = lm[8];
    const middleTip = lm[12];
    const ringTip = lm[16];
    const pinkyTip = lm[20];
    const indexPip = lm[6];
    const middlePip = lm[10];
    const ringPip = lm[14];
    const pinkyPip = lm[18];

    const pinchDist = Math.hypot(thumbTip.x - indexTip.x, thumbTip.y - indexTip.y);
    const indexExtended = indexTip.y < indexPip.y - 0.02;
    const middleExtended = middleTip.y < middlePip.y - 0.02;
    const ringExtended = ringTip.y < ringPip.y - 0.02;
    const pinkyExtended = pinkyTip.y < pinkyPip.y - 0.02;

    const thumbUp =
      thumbTip.y < thumbIp.y - 0.025 &&
      !indexExtended &&
      !middleExtended &&
      !ringExtended &&
      !pinkyExtended;

    if (!indexExtended && !middleExtended && !ringExtended && !pinkyExtended && !thumbUp) {
      return "fist";
    }
    if (thumbUp) {
      return "thumb-up";
    }
    if (pinchDist < 0.052) {
      return "pinch-enter";
    }
    if (pinchDist < 0.078 && pinchState.active) {
      return "pinch-hold";
    }
    if (indexExtended && middleExtended && !ringExtended && !pinkyExtended) {
      return "v-sign";
    }
    if (indexExtended && middleExtended && ringExtended && pinkyExtended) {
      return "open-palm";
    }
    return "point";
  }

  function hitTestWorldPoint(wx, wy) {
    for (let i = state.notes.length - 1; i >= 0; i--) {
      const nt = state.notes[i];
      if (wx >= nt.x && wx <= nt.x + 215 && wy >= nt.y && wy <= nt.y + 135) {
        return { kind: "note", item: nt };
      }
    }
    for (let i = state.nodes.length - 1; i >= 0; i--) {
      const n = state.nodes[i];
      if (wx >= n.x && wx <= n.x + 220 && wy >= n.y && wy <= n.y + 72) {
        return { kind: "node", item: n };
      }
    }
    return null;
  }

  function updateDwell(key, screenX, screenY, onComplete) {
    const ring = document.getElementById("wsDwellRing");
    if (!dwellEnabled || !key || gesturesLocked) {
      dwellCtx = { key: null, startedAt: 0, triggered: false };
      if (ring) ring.classList.remove("is-visible");
      return;
    }

    const now = Date.now();
    if (dwellCtx.key !== key) {
      dwellCtx = { key, startedAt: now, triggered: false };
    }

    const elapsed = now - dwellCtx.startedAt;
    const duration = 800; // 0,8 s podržení
    const progress = Math.min(1, elapsed / duration);

    if (ring) {
      ring.classList.add("is-visible");
      ring.style.setProperty("--dwell-deg", `${Math.round(progress * 360)}deg`);
    }

    if (!dwellCtx.triggered && elapsed >= duration) {
      dwellCtx.triggered = true;
      if (ring) ring.classList.remove("is-visible");
      onComplete(screenX, screenY);
    }
  }

  function drawHandOverlay(allLandmarks) {
    const canvas = document.getElementById("wsCamOverlay");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!allLandmarks || !allLandmarks.length) return;

    const palette = ["#38bdf8", "#34d399"];
    allLandmarks.forEach((lm, idx) => {
      ctx.fillStyle = palette[idx % palette.length];
      lm.forEach((pt) => {
        ctx.beginPath();
        ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 3.5, 0, Math.PI * 2);
        ctx.fill();
      });
    });
  }

  function processHandFrame(allLandmarks) {
    const cursorEl = document.getElementById("wsHandCursor");
    const labelEl = document.getElementById("wsCursorLabel");

    if (!allLandmarks || !allLandmarks.length) {
      drawHandOverlay(null);
      if (pinchState.grabbed) {
        pinchState.lostFrames += 1;
        if (pinchState.lostFrames > 8) {
          pinchState.active = false;
          pinchState.grabbed = null;
          pinchState.lostFrames = 0;
          saveState();
        }
      }
      handPanAnchor = null;
      twoHandZoomAnchor = null;
      airStrokeActive = false;
      updateDwell(null);
      if (cursorEl) cursorEl.classList.add("hidden");
      return;
    }

    pinchState.lostFrames = 0;
    drawHandOverlay(allLandmarks);

    // Dvou-ruký zoom podle vzdálenosti obou zápěstí
    if (allLandmarks.length >= 2 && !gesturesLocked) {
      const w1 = allLandmarks[0][0];
      const w2 = allLandmarks[1][0];
      const dist = Math.hypot(w1.x - w2.x, w1.y - w2.y);
      if (!twoHandZoomAnchor) {
        twoHandZoomAnchor = { dist, zoom };
      } else {
        const ratio = dist / Math.max(0.05, twoHandZoomAnchor.dist);
        zoom = Math.max(
          0.55,
          Math.min(1.85, Number((twoHandZoomAnchor.zoom * ratio).toFixed(2)))
        );
        applyWorldTransform();
      }
    } else {
      twoHandZoomAnchor = null;
    }

    const lm = allLandmarks[0];
    const handScale = estimateHandScale(lm);

    // Kalibrace pohybového rozsahu (2 kroky)
    if (calibration.step > 0) {
      const mx = 1 - lm[8].x;
      const my = lm[8].y;
      if (calibration.step === 1) {
        calibration.minX = Math.max(0.02, Math.min(0.45, mx));
        calibration.minY = Math.max(0.02, Math.min(0.45, my));
        calibration.step = 2;
        setCamBadge("Kalibrace 2/2: zvedni ruku vpravo dolů", "active");
      } else if (calibration.step === 2) {
        calibration.maxX = Math.max(0.55, Math.min(0.98, mx));
        calibration.maxY = Math.max(0.55, Math.min(0.98, my));
        calibration.step = 0;
        setCamBadge("Kalibrace hotová • Kamera aktivní", "active");
      }
    }

    const { screenX, screenY, worldX, worldY, snappedHit } = mapHandToCanvas(
      lm[8].x,
      lm[8].y,
      handScale
    );

    const rawGesture = detectHandGesture(lm);
    const isPinching =
      rawGesture === "pinch-enter" || (rawGesture === "pinch-hold" && pinchState.active);

    if (rawGesture === "fist") {
      gesturesLocked = true;
      pinchState.active = false;
      pinchState.grabbed = null;
      airStrokeActive = false;
      setCamBadge("Gesta pozastavena (pěst)", "locked");
    } else if (gesturesLocked && rawGesture === "open-palm") {
      gesturesLocked = false;
      setCamBadge("Kamera aktivní (gesta zapnuta)", "active");
    }

    if (cursorEl) {
      cursorEl.classList.remove("hidden");
      cursorEl.style.left = `${screenX}px`;
      cursorEl.style.top = `${screenY}px`;
      cursorEl.classList.toggle("is-pinch", isPinching);
      cursorEl.classList.toggle("is-pan", rawGesture === "open-palm" && !gesturesLocked);
      cursorEl.classList.toggle("is-draw", airDrawMode && !gesturesLocked);
      cursorEl.classList.toggle("is-locked", gesturesLocked);
    }

    if (labelEl) {
      if (gesturesLocked) labelEl.textContent = "Zámek (otevři dlaň)";
      else if (isPinching) labelEl.textContent = "Chytám / táhnu";
      else if (rawGesture === "open-palm") labelEl.textContent = "Posun plochy";
      else if (rawGesture === "v-sign") labelEl.textContent = "Barva";
      else if (rawGesture === "thumb-up") labelEl.textContent = "Nový prvek";
      else if (airDrawMode) labelEl.textContent = "Kreslím náčrt";
      else labelEl.textContent = "Míření";
    }

    if (gesturesLocked) {
      updateDwell(null);
      return;
    }

    // Kruhové menu – zvýraznění položky pod kurzorem
    if (radialOpen) {
      const menuEl = document.querySelector(".ws-radial-menu");
      if (menuEl) {
        menuEl.querySelectorAll(".ws-radial-btn").forEach((btn) => {
          const r = btn.getBoundingClientRect();
          const wrapRect = document.getElementById("wsCanvasWrap")?.getBoundingClientRect();
          if (!wrapRect) return;
          const bx = r.left - wrapRect.left + r.width / 2;
          const by = r.top - wrapRect.top + r.height / 2;
          const hover = Math.hypot(screenX - bx, screenY - by) < 42;
          btn.classList.toggle("is-hover", hover);
          if (hover && isPinching) {
            runRadialAction(btn.dataset.radialAct);
          }
        });
      }
      return;
    }

    // Pinch: chytit a přetáhnout uzel / lístek
    if (isPinching) {
      pinchState.active = true;
      handPanAnchor = null;
      updateDwell(null);

      if (!pinchState.grabbed) {
        const hit = snappedHit || hitTestWorldPoint(worldX, worldY);
        if (hit) {
          selectedItem = { kind: hit.kind, id: hit.item.id };
          pinchState.grabbed = {
            kind: hit.kind,
            id: hit.item.id,
            offsetX: worldX - hit.item.x,
            offsetY: worldY - hit.item.y
          };
          renderCanvas();
          renderInspector();
        }
      } else {
        const nextX = Math.round(worldX - pinchState.grabbed.offsetX);
        const nextY = Math.round(worldY - pinchState.grabbed.offsetY);
        if (pinchState.grabbed.kind === "node") {
          const n = state.nodes.find((item) => item.id === pinchState.grabbed.id);
          if (n) {
            const dx = nextX - n.x;
            const dy = nextY - n.y;
            n.x = nextX;
            n.y = nextY;
            state.notes.forEach((nt) => {
              if (nt.pinnedNodeId === n.id) {
                nt.x += dx;
                nt.y += dy;
              }
            });
            renderCanvas();
          }
        } else {
          const nt = state.notes.find((item) => item.id === pinchState.grabbed.id);
          if (nt) {
            nt.x = nextX;
            nt.y = nextY;
            if (nt.pinnedNodeId) {
              const anchor = state.nodes.find((n) => n.id === nt.pinnedNodeId);
              if (anchor) {
                nt.offsetX = nt.x - anchor.x;
                nt.offsetY = nt.y - anchor.y;
              }
            }
            renderCanvas();
          }
        }
      }
      return;
    }

    // Uvolnění pinch
    if (pinchState.grabbed) {
      pinchState.active = false;
      pinchState.grabbed = null;
      saveState();
    } else {
      pinchState.active = false;
    }

    // Kreslení ukazováčkem přímo do náčrtu vybraného lístku
    if (
      airDrawMode &&
      rawGesture === "point" &&
      selectedItem &&
      selectedItem.kind === "note"
    ) {
      const noteObj = getSelectedObject();
      if (noteObj) {
        if (!airStrokeActive) {
          airStrokeActive = { x: worldX, y: worldY };
        } else {
          const currPt = { x: worldX, y: worldY };
          if (Math.hypot(currPt.x - airStrokeActive.x, currPt.y - airStrokeActive.y) > 4) {
            appendAirStrokeToNote(noteObj, airStrokeActive, currPt);
            airStrokeActive = currPt;
          }
        }
        return;
      }
    } else if (airStrokeActive) {
      airStrokeActive = false;
      saveState();
    }

    // Otevřená dlaň: posun celého plátna
    if (rawGesture === "open-palm") {
      updateDwell(null);
      if (!handPanAnchor) {
        handPanAnchor = { x: screenX, y: screenY, panX: pan.x, panY: pan.y };
      } else {
        pan.x = Math.round(handPanAnchor.panX + (screenX - handPanAnchor.x) * 1.45);
        pan.y = Math.round(handPanAnchor.panY + (screenY - handPanAnchor.y) * 1.45);
        applyWorldTransform();
      }
      return;
    }
    handPanAnchor = null;

    const now = Date.now();

    // Gesto "V": přepnutí barvy vybraného prvku
    if (rawGesture === "v-sign" && now - lastGestureActionAt > 950) {
      lastGestureActionAt = now;
      cycleSelectedColor();
      return;
    }

    // Gesto "Palec nahoru": vytvoření nového lístku nebo poduzlu na pozici kurzoru
    if (rawGesture === "thumb-up" && now - lastGestureActionAt > 1200) {
      lastGestureActionAt = now;
      const parentId = selectedItem?.kind === "node" ? selectedItem.id : null;
      if (parentId) {
        createNode("Nový poduzel", parentId, Math.round(worldX), Math.round(worldY));
      } else {
        createNote("Nový lístek", null, Math.round(worldX), Math.round(worldY));
      }
      return;
    }

    // Dwell-click (potvrzení podržením ukazováčku nad cílem)
    const targetHit = snappedHit || hitTestWorldPoint(worldX, worldY);
    if (targetHit && rawGesture === "point") {
      updateDwell(`${targetHit.kind}-${targetHit.item.id}`, screenX, screenY, () => {
        selectedItem = { kind: targetHit.kind, id: targetHit.item.id };
        renderCanvas();
        renderInspector();
      });
    } else {
      updateDwell(null);
    }
  }

  async function initHandLandmarker() {
    if (handLandmarker) return handLandmarker;
    const vision = await import(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm"
    );
    const filesetResolver = await vision.FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
    );
    handLandmarker = await vision.HandLandmarker.createFromOptions(filesetResolver, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
        delegate: "GPU"
      },
      runningMode: "VIDEO",
      numHands: 2
    });
    return handLandmarker;
  }

  function loopCameraFrame() {
    if (!camEnabled) return;
    const video = document.getElementById("wsCamVideo");
    if (video && video.readyState >= 2 && handLandmarker) {
      if (video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        const result = handLandmarker.detectForVideo(video, performance.now());
        processHandFrame(result?.landmarks || []);
      }
    }
    camRafId = requestAnimationFrame(loopCameraFrame);
  }

  async function startCamera() {
    if (camEnabled) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCamBadge("Kamera není podporována", "error");
      return;
    }

    try {
      setCamBadge("Spouštím kameru...", "off");
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 480, facingMode: "user" },
        audio: false
      });

      const video = document.getElementById("wsCamVideo");
      if (video) {
        video.srcObject = camStream;
        await video.play();
      }

      await initHandLandmarker();
      camEnabled = true;
      gesturesLocked = false;
      setCamBadge("Kamera aktivní (gesta zapnuta)", "active");
      const btn = document.getElementById("wsCamToggleBtn");
      if (btn) btn.textContent = "Vypnout kameru";
      loopCameraFrame();
    } catch {
      setCamBadge("Přístup ke kameře zamítnut / chyba", "error");
    }
  }

  function stopCamera() {
    camEnabled = false;
    gesturesLocked = false;
    calibration.step = 0;
    pinchState = { active: false, lostFrames: 0, grabbed: null };
    handPanAnchor = null;
    twoHandZoomAnchor = null;
    airStrokeActive = false;
    smoothHand.init = false;
    updateDwell(null);

    if (camRafId) {
      cancelAnimationFrame(camRafId);
      camRafId = null;
    }
    if (camStream) {
      camStream.getTracks().forEach((t) => t.stop());
      camStream = null;
    }
    const video = document.getElementById("wsCamVideo");
    if (video) video.srcObject = null;

    document.getElementById("wsHandCursor")?.classList.add("hidden");
    drawHandOverlay(null);
    setCamBadge("Kamera vypnuta", "off");
    const btn = document.getElementById("wsCamToggleBtn");
    if (btn) btn.textContent = "Zapnout kameru";
  }

  async function toggleCamera() {
    if (camEnabled) {
      stopCamera();
    } else {
      await startCamera();
    }
  }

  function bindCanvasInteractions() {
    const wrap = document.getElementById("wsCanvasWrap");
    if (!wrap) return;

    wrap.addEventListener("pointerdown", (ev) => {
      if (ev.target.closest(".ws-radial-menu")) return;
      if (ev.button !== 0 && ev.pointerType === "mouse") return;

      if (radialOpen) {
        radialOpen = false;
        renderRadialMenu();
      }

      const nodeEl = ev.target.closest(".ws-node");
      if (nodeEl) {
        const id = Number(nodeEl.dataset.nodeId);
        const node = state.nodes.find((n) => n.id === id);
        if (!node) return;
        selectedItem = { kind: "node", id };
        dragCtx = {
          type: "node",
          id,
          startX: ev.clientX,
          startY: ev.clientY,
          origX: node.x,
          origY: node.y
        };
        renderCanvas();
        renderInspector();
        return;
      }

      const noteEl = ev.target.closest(".ws-note");
      if (noteEl) {
        const id = Number(noteEl.dataset.noteId);
        const note = state.notes.find((nt) => nt.id === id);
        if (!note) return;
        selectedItem = { kind: "note", id };
        dragCtx = {
          type: "note",
          id,
          startX: ev.clientX,
          startY: ev.clientY,
          origX: note.x,
          origY: note.y
        };
        renderCanvas();
        renderInspector();
        return;
      }

      selectedItem = null;
      dragCtx = {
        type: "pan",
        startX: ev.clientX,
        startY: ev.clientY,
        origX: pan.x,
        origY: pan.y
      };
      renderCanvas();
      renderInspector();
    });

    window.addEventListener("pointermove", (ev) => {
      if (!dragCtx) return;
      const dx = (ev.clientX - dragCtx.startX) / zoom;
      const dy = (ev.clientY - dragCtx.startY) / zoom;

      if (dragCtx.type === "pan") {
        pan.x = Math.round(dragCtx.origX + (ev.clientX - dragCtx.startX));
        pan.y = Math.round(dragCtx.origY + (ev.clientY - dragCtx.startY));
        applyWorldTransform();
        return;
      }

      if (dragCtx.type === "node") {
        const n = state.nodes.find((item) => item.id === dragCtx.id);
        if (!n) return;
        const nextX = Math.round(dragCtx.origX + dx);
        const nextY = Math.round(dragCtx.origY + dy);
        const moveX = nextX - n.x;
        const moveY = nextY - n.y;
        n.x = nextX;
        n.y = nextY;
        state.notes.forEach((nt) => {
          if (nt.pinnedNodeId === n.id) {
            nt.x += moveX;
            nt.y += moveY;
          }
        });
        renderCanvas();
        return;
      }

      if (dragCtx.type === "note") {
        const nt = state.notes.find((item) => item.id === dragCtx.id);
        if (!nt) return;
        nt.x = Math.round(dragCtx.origX + dx);
        nt.y = Math.round(dragCtx.origY + dy);
        if (nt.pinnedNodeId) {
          const anchor = state.nodes.find((n) => n.id === nt.pinnedNodeId);
          if (anchor) {
            nt.offsetX = nt.x - anchor.x;
            nt.offsetY = nt.y - anchor.y;
          }
        }
        renderCanvas();
      }
    });

    window.addEventListener("pointerup", () => {
      if (!dragCtx) return;
      const wasMove = dragCtx.type === "node" || dragCtx.type === "note";
      dragCtx = null;
      if (wasMove) {
        saveState();
      }
    });

    wrap.addEventListener(
      "wheel",
      (ev) => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.08 : 0.92;
        zoom = Math.max(0.55, Math.min(1.85, Number((zoom * factor).toFixed(2))));
        applyWorldTransform();
      },
      { passive: false }
    );
  }

  function bindToolbarEvents() {
    document.getElementById("wsAddNodeBtn")?.addEventListener("click", () => {
      const input = document.getElementById("wsNewTextInput");
      const val = input?.value.trim() || "Nový uzel";
      const parentId =
        selectedItem && selectedItem.kind === "node" ? selectedItem.id : null;
      createNode(val, parentId);
      if (input) input.value = "";
    });

    document.getElementById("wsAddNoteBtn")?.addEventListener("click", () => {
      const input = document.getElementById("wsNewTextInput");
      const val = input?.value.trim() || "Nový lístek";
      const pinId =
        selectedItem && selectedItem.kind === "node" ? selectedItem.id : null;
      createNote(val, pinId);
      if (input) input.value = "";
    });

    document.getElementById("wsEmptyStartBtn")?.addEventListener("click", () => {
      createNode("Hlavní téma", null, 340, 220);
    });

    document.getElementById("wsCenterBtn")?.addEventListener("click", () => {
      pan = { x: 0, y: 0 };
      zoom = 1;
      applyWorldTransform();
    });

    document.getElementById("wsCamToggleBtn")?.addEventListener("click", toggleCamera);

    document.getElementById("wsFarModeSelect")?.addEventListener("change", (e) => {
      farMode = e.target.value === "far";
    });

    document.getElementById("wsCalibrateBtn")?.addEventListener("click", () => {
      if (!camEnabled) {
        setCamBadge("Nejprve zapni kameru", "error");
        return;
      }
      calibration.step = 1;
      setCamBadge("Kalibrace 1/2: zvedni ruku vlevo nahoru", "active");
    });

    document.getElementById("wsDwellToggleBtn")?.addEventListener("click", () => {
      dwellEnabled = !dwellEnabled;
      const btn = document.getElementById("wsDwellToggleBtn");
      if (btn) btn.textContent = dwellEnabled ? "Dwell klik: ZAP" : "Dwell klik: VYP";
    });

    document.getElementById("wsRadialBtn")?.addEventListener("click", () => {
      radialOpen = !radialOpen;
      const wrap = document.getElementById("wsCanvasWrap");
      if (wrap) {
        const rect = wrap.getBoundingClientRect();
        radialPos = {
          x: smoothHand.init ? smoothHand.x : rect.width / 2,
          y: smoothHand.init ? smoothHand.y : rect.height / 2
        };
      }
      renderRadialMenu();
    });

    document.addEventListener("click", (ev) => {
      const nDot = ev.target.closest("[data-ws-node-color]");
      if (nDot) {
        activeColor = nDot.dataset.wsNodeColor;
        const obj = getSelectedObject();
        if (obj && selectedItem?.kind === "node") {
          obj.color = activeColor;
          renderPalette();
          saveState();
        } else {
          renderPalette();
        }
        return;
      }

      const ntDot = ev.target.closest("[data-ws-note-color]");
      if (ntDot) {
        activeNoteColor = ntDot.dataset.wsNoteColor;
        const obj = getSelectedObject();
        if (obj && selectedItem?.kind === "note") {
          obj.color = activeNoteColor;
          renderPalette();
          saveState();
        } else {
          renderPalette();
        }
      }
    });
  }

  function render() {
    state = loadState();
    renderPalette();
    renderCanvas();
    renderInspector();
  }

  bindToolbarEvents();
  bindCanvasInteractions();
  render();

  window.PracovniPlochaModule = {
    render,
    onSectionLeave: () => {
      if (camEnabled) {
        stopCamera();
      }
    }
  };
})();
