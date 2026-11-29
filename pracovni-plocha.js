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

  // Prázdný výchozí stav — vše si tvoříš přímo na ploše
  let state = loadState();
  let activeColor = NODE_COLORS[0];
  let activeNoteColor = NOTE_COLORS[0];
  let selectedItem = null; // { kind: "node" | "note", id: number }
  let pan = { x: 0, y: 0 };
  let zoom = 1;

  // Interakce myší / dotykem
  let dragCtx = null; // { type: "node" | "note" | "pan", id?: number, startX, startY, origX, origY, prevPos? }
  let drawingSketch = false;
  let lastSketchPt = null;

  // Kamera & gesta rukou (MediaPipe)
  let camEnabled = false;
  let farMode = true; // 1.5 - 3 m režim citlivosti
  let camStream = null;
  let camRafId = null;
  let handLandmarker = null;
  let lastVideoTime = -1;
  let smoothHand = { x: 0.5, y: 0.5, init: false };
  let lastGestureActionAt = 0;
  let grabbedByHand = null; // { kind: "node" | "note", id: number, offsetX: number, offsetY: number }
  let handPanAnchor = null;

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
    if (prev && opts.includes(prev)) {
      sel.value = prev;
    } else {
      sel.value = "Skupinové";
    }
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

    const existingNodes = world.querySelectorAll(".ws-node, .ws-note");
    existingNodes.forEach((el) => el.remove());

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

  function renderInspector() {
    const body = document.getElementById("wsInspectorBody");
    if (!body) return;

    const obj = getSelectedObject();
    if (!obj || !selectedItem) {
      body.innerHTML = `
        <p class="muted" style="font-size:0.84rem">
          Vyber kliknutím (nebo gestem) jakýkoliv <strong>uzel mind mapy</strong> nebo <strong>lístek</strong> na ploše pro úpravu textu, barvy, připnutí či náčrtu.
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

    // Lístek s poznámkou + rychlé štítky + diktování + náčrt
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
        <canvas id="wsSketchPad" class="ws-sketch-pad" width="276" height="140"></canvas>
        <div class="ws-quick-tags" style="margin-top:0.35rem">
          <button type="button" class="btn-sm" id="wsClearSketchBtn">Smazat náčrt</button>
          <button type="button" class="btn-sm" id="wsInspDelete">Smazat lístek</button>
        </div>
      </div>
    `;

    drawSketchIntoCanvas(obj.sketchData || "");

    const textEl = document.getElementById("wsInspNoteText");
    textEl?.addEventListener("input", (e) => {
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
      window.alert("Tento prohlížeč nepodporuje hlasové diktování. Můžeš použít rychlé štítky nebo klávesnici.");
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

  // --- Ovládání rukama na dálku přes kameru (MediaPipe Tasks Vision) ---
  function setCamBadge(text, mode) {
    const el = document.getElementById("wsCamStatus");
    if (!el) return;
    el.textContent = text;
    el.className = "ws-cam-status";
    if (mode === "active") el.classList.add("is-active");
    if (mode === "error") el.classList.add("is-error");
  }

  function mapNormalizedToCanvas(nx, ny) {
    // Zrcadlené x, při režimu "Na dálku" (1.5 - 3 m) roztáhneme střední výřez přes celou plochu
    const mirroredX = 1 - nx;
    const gain = farMode ? 1.85 : 1.25;
    const cx = 0.5 + (mirroredX - 0.5) * gain;
    const cy = 0.5 + (ny - 0.5) * gain;
    const clampedX = Math.max(0.02, Math.min(0.98, cx));
    const clampedY = Math.max(0.02, Math.min(0.98, cy));

    if (!smoothHand.init) {
      smoothHand = { x: clampedX, y: clampedY, init: true };
    } else {
      const alpha = 0.28;
      smoothHand.x = smoothHand.x + (clampedX - smoothHand.x) * alpha;
      smoothHand.y = smoothHand.y + (clampedY - smoothHand.y) * alpha;
    }

    const wrap = document.getElementById("wsCanvasWrap");
    if (!wrap) return { screenX: 0, screenY: 0, worldX: 0, worldY: 0 };
    const rect = wrap.getBoundingClientRect();
    const screenX = smoothHand.x * rect.width;
    const screenY = smoothHand.y * rect.height;
    const worldX = (screenX - pan.x) / zoom;
    const worldY = (screenY - pan.y) / zoom;
    return { screenX, screenY, worldX, worldY };
  }

  function detectHandGesture(lm) {
    const thumbTip = lm[4];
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

    if (pinchDist < 0.055) {
      return "pinch";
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

  function drawHandOverlay(lm) {
    const canvas = document.getElementById("wsCamOverlay");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!lm || !lm.length) return;

    ctx.fillStyle = "#38bdf8";
    lm.forEach((pt) => {
      ctx.beginPath();
      ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 3.5, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  function processHandFrame(landmarks) {
    const cursorEl = document.getElementById("wsHandCursor");
    if (!landmarks || !landmarks.length) {
      grabbedByHand = null;
      handPanAnchor = null;
      drawHandOverlay(null);
      if (cursorEl) cursorEl.classList.add("hidden");
      return;
    }

    const lm = landmarks[0];
    drawHandOverlay(lm);

    const { screenX, screenY, worldX, worldY } = mapNormalizedToCanvas(lm[8].x, lm[8].y);
    const gesture = detectHandGesture(lm);

    if (cursorEl) {
      cursorEl.classList.remove("hidden");
      cursorEl.style.left = `${screenX}px`;
      cursorEl.style.top = `${screenY}px`;
      cursorEl.classList.toggle("is-pinch", gesture === "pinch");
      cursorEl.classList.toggle("is-pan", gesture === "open-palm");
    }

    const now = Date.now();

    if (gesture === "pinch") {
      handPanAnchor = null;
      if (!grabbedByHand) {
        const hit = hitTestWorldPoint(worldX, worldY);
        if (hit) {
          selectedItem = { kind: hit.kind, id: hit.item.id };
          grabbedByHand = {
            kind: hit.kind,
            id: hit.item.id,
            offsetX: worldX - hit.item.x,
            offsetY: worldY - hit.item.y
          };
          renderCanvas();
          renderInspector();
        }
      } else {
        const nextX = Math.round(worldX - grabbedByHand.offsetX);
        const nextY = Math.round(worldY - grabbedByHand.offsetY);
        if (grabbedByHand.kind === "node") {
          const n = state.nodes.find((item) => item.id === grabbedByHand.id);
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
          const nt = state.notes.find((item) => item.id === grabbedByHand.id);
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
    if (grabbedByHand) {
      grabbedByHand = null;
      saveState();
    }

    if (gesture === "open-palm") {
      if (!handPanAnchor) {
        handPanAnchor = { x: screenX, y: screenY, panX: pan.x, panY: pan.y };
      } else {
        pan.x = Math.round(handPanAnchor.panX + (screenX - handPanAnchor.x) * 1.4);
        pan.y = Math.round(handPanAnchor.panY + (screenY - handPanAnchor.y) * 1.4);
        applyWorldTransform();
      }
      return;
    }
    handPanAnchor = null;

    // Gesto "V" přepne barvu vybraného prvku s cooldownem 900 ms
    if (gesture === "v-sign" && now - lastGestureActionAt > 900) {
      lastGestureActionAt = now;
      cycleSelectedColor();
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
      numHands: 1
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

  async function toggleCamera() {
    if (camEnabled) {
      camEnabled = false;
      if (camRafId) cancelAnimationFrame(camRafId);
      if (camStream) {
        camStream.getTracks().forEach((t) => t.stop());
        camStream = null;
      }
      smoothHand.init = false;
      grabbedByHand = null;
      document.getElementById("wsHandCursor")?.classList.add("hidden");
      drawHandOverlay(null);
      setCamBadge("Kamera vypnuta", "off");
      const btn = document.getElementById("wsCamToggleBtn");
      if (btn) btn.textContent = "Zapnout kameru";
      return;
    }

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
      setCamBadge("Kamera aktivní (gesta zapnuta)", "active");
      const btn = document.getElementById("wsCamToggleBtn");
      if (btn) btn.textContent = "Vypnout kameru";
      loopCameraFrame();
    } catch {
      setCamBadge("Přístup ke kameře zamítnut / chyba", "error");
    }
  }

  function bindCanvasInteractions() {
    const wrap = document.getElementById("wsCanvasWrap");
    if (!wrap) return;

    wrap.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 && ev.pointerType === "mouse") return;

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

      // Kliknutí na volné plátno -> posun plátna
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
    render
  };
})();
