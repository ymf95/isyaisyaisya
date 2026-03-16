/*
  Mario & Ucup - retro 2D platformer (Canvas)

  Goals:
  - Simple, readable engine (no libs)
  - Retro pixel look via low internal resolution + nearest-neighbor scaling
  - 2 levels + castle scene + boss fight (3 jumps) + ending dialogue

  Controls:
  - Left/Right: Arrow keys or A/D
  - Jump: Space / W / ArrowUp
  - Restart: R (during gameplay)
*/

(() => {
  "use strict";

  // ---------- DOM ----------
  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");

  const overlay = document.getElementById("nameOverlay");
  const nameForm = document.getElementById("nameForm");
  const nameInput = document.getElementById("nameInput");

  // Register service worker (PWA offline) when served over http(s).
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // If SW fails (e.g., opened via file://), game still runs fine.
      });
    });
  }

  // ---------- Retro render setup ----------
  // Internal "virtual" resolution. We render everything here then scale up.
  const VIRTUAL_W = 320;
  const VIRTUAL_H = 180;
  const SCALE = 3; // canvas is 960x540 in HTML; this is mostly cosmetic.

  // Create a small buffer canvas for crisp pixels.
  const buffer = document.createElement("canvas");
  buffer.width = VIRTUAL_W;
  buffer.height = VIRTUAL_H;
  const bctx = buffer.getContext("2d");

  function blitBufferToScreen() {
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(buffer, 0, 0, VIRTUAL_W * SCALE, VIRTUAL_H * SCALE);
  }

  // ---------- Helpers ----------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function aabbIntersect(a, b) {
    return (
      a.x < b.x + b.w &&
      a.x + a.w > b.x &&
      a.y < b.y + b.h &&
      a.y + a.h > b.y
    );
  }

  // Basic "sweep" style resolution using axis separation.
  function moveAndCollide(entity, solids, dt) {
    // X axis
    entity.x += entity.vx * dt;
    for (const s of solids) {
      if (!aabbIntersect(entity, s)) continue;
      if (entity.vx > 0) entity.x = s.x - entity.w;
      else if (entity.vx < 0) entity.x = s.x + s.w;
      entity.vx = 0;
    }

    // Y axis
    entity.y += entity.vy * dt;
    entity.onGround = false;
    for (const s of solids) {
      if (!aabbIntersect(entity, s)) continue;
      if (entity.vy > 0) {
        entity.y = s.y - entity.h;
        entity.vy = 0;
        entity.onGround = true;
      } else if (entity.vy < 0) {
        entity.y = s.y + s.h;
        entity.vy = 0;
      }
    }
  }

  // ---------- Input ----------
  const keys = new Set();
  const touch = {
    left: false,
    right: false,
    jump: false,
    jumpPressed: false, // edge
  };

  window.addEventListener("keydown", (e) => {
    // Prevent page scroll for space/arrows.
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "].includes(e.key)) e.preventDefault();
    keys.add(e.key.toLowerCase());
  });
  window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));

  const isDown = (k) => keys.has(k);
  const leftDown = () => touch.left || isDown("arrowleft") || isDown("a");
  const rightDown = () => touch.right || isDown("arrowright") || isDown("d");
  const jumpDown = () => touch.jump || isDown(" ") || isDown("arrowup") || isDown("w");

  // Jump needs edge detection.
  let wasJumpDown = false;
  function jumpPressedThisFrame() {
    // Touch jump uses its own edge (so holding button doesn't spam)
    if (touch.jumpPressed) {
      touch.jumpPressed = false;
      return true;
    }
    const now = jumpDown();
    const pressed = now && !wasJumpDown;
    wasJumpDown = now;
    return pressed;
  }

  // Touch UI wiring (safe if elements don't exist).
  const btnLeft = document.getElementById("btnLeft");
  const btnRight = document.getElementById("btnRight");
  const btnJump = document.getElementById("btnJump");

  function bindHoldButton(el, onDown, onUp) {
    if (!el) return;
    const down = (e) => {
      e.preventDefault();
      onDown();
      try {
        el.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore
      }
    };
    const up = (e) => {
      e.preventDefault();
      onUp();
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("pointerleave", up);
  }

  bindHoldButton(
    btnLeft,
    () => (touch.left = true),
    () => (touch.left = false)
  );
  bindHoldButton(
    btnRight,
    () => (touch.right = true),
    () => (touch.right = false)
  );
  bindHoldButton(
    btnJump,
    () => {
      touch.jump = true;
      touch.jumpPressed = true;
    },
    () => (touch.jump = false)
  );

  // ---------- Dialogue / Scenes ----------
  const Scene = Object.freeze({
    NAME: "NAME",
    INTRO: "INTRO",
    PLAYING: "PLAYING",
    CASTLE: "CASTLE",
    BOSS: "BOSS",
    ENDING: "ENDING",
    TAMAT: "TAMAT",
  });

  function createDialogue(lines, { skippable = true, speed = 38 } = {}) {
    return {
      lines: lines.map((l) => l.replaceAll("{name}", playerName)),
      idx: 0,
      shown: 0,
      skippable,
      speed, // chars per second
      done() {
        return this.idx >= this.lines.length;
      },
      currentLine() {
        return this.lines[Math.min(this.idx, this.lines.length - 1)] ?? "";
      },
      update(dt) {
        if (this.done()) return;
        const line = this.currentLine();
        this.shown += this.speed * dt;
        if (this.shown > line.length) this.shown = line.length;
      },
      advance() {
        if (this.done()) return;
        const line = this.currentLine();
        if (this.shown < line.length) {
          this.shown = line.length; // fast-forward typing
          return;
        }
        this.idx += 1;
        this.shown = 0;
      },
      visibleText() {
        const line = this.currentLine();
        return line.slice(0, Math.floor(this.shown));
      },
    };
  }

  // ---------- Level data ----------
  // Tile size is conceptual; we use rectangles (easier than a full tilemap).
  // Coordinates are in "world units" using pixels at virtual resolution.
  const LEVELS = [
    {
      name: "Level 1 - Rumput Ceria",
      width: 1600,
      spawn: { x: 24, y: 90 },
      checkpoint: { x: 24, y: 90 },
      solids: [
        // Ground segments (with gaps)
        { x: 0, y: 150, w: 500, h: 40, kind: "ground" },
        { x: 560, y: 150, w: 520, h: 40, kind: "ground" },
        { x: 1120, y: 150, w: 480, h: 40, kind: "ground" },

        // Floating blocks
        { x: 220, y: 110, w: 36, h: 12, kind: "block" },
        { x: 260, y: 90, w: 36, h: 12, kind: "block" },
        { x: 300, y: 110, w: 36, h: 12, kind: "block" },

        { x: 760, y: 120, w: 56, h: 12, kind: "block" },
        { x: 820, y: 100, w: 36, h: 12, kind: "block" },

        // Pipe
        // Pipe (made shorter for easier jumps)
        { x: 980, y: 132, w: 42, h: 18, kind: "pipe" },
      ],
      coins: [
        { x: 232, y: 96, taken: false },
        { x: 272, y: 76, taken: false },
        { x: 312, y: 96, taken: false },
        { x: 780, y: 108, taken: false },
        { x: 840, y: 88, taken: false },
        { x: 1180, y: 132, taken: false },
        { x: 1220, y: 132, taken: false },
      ],
      enemies: [
        { x: 360, y: 134, w: 14, h: 14, vx: -18, alive: true },
        { x: 720, y: 134, w: 14, h: 14, vx: -20, alive: true },
        { x: 1260, y: 134, w: 14, h: 14, vx: -22, alive: true },
      ],
      goal: { x: 1540, y: 100, w: 40, h: 60, kind: "flag" },
      deco: {
        clouds: [
          { x: 90, y: 28 },
          { x: 420, y: 18 },
          { x: 760, y: 30 },
          { x: 1080, y: 22 },
          { x: 1360, y: 16 },
        ],
        trees: [
          { x: 120, y: 150 },
          { x: 640, y: 150 },
          { x: 1320, y: 150 },
        ],
      },
    },
    {
      name: "Level 2 - Jalan ke Kastil",
      width: 1700,
      spawn: { x: 24, y: 90 },
      checkpoint: { x: 24, y: 90 },
      solids: [
        { x: 0, y: 150, w: 420, h: 40, kind: "ground" },
        { x: 500, y: 150, w: 320, h: 40, kind: "ground" },
        { x: 880, y: 150, w: 420, h: 40, kind: "ground" },
        { x: 1360, y: 150, w: 340, h: 40, kind: "ground" },

        { x: 160, y: 115, w: 36, h: 12, kind: "block" },
        { x: 200, y: 95, w: 36, h: 12, kind: "block" },
        { x: 240, y: 75, w: 36, h: 12, kind: "block" },

        { x: 620, y: 120, w: 56, h: 12, kind: "block" },
        { x: 680, y: 105, w: 36, h: 12, kind: "block" },
        { x: 740, y: 90, w: 36, h: 12, kind: "block" },

        // Two pipes
        // Pipes (shorter for phone-friendly play)
        { x: 1040, y: 132, w: 42, h: 18, kind: "pipe" },
        { x: 1200, y: 128, w: 46, h: 22, kind: "pipe" },

        // Castle floor platform (pre-boss trigger zone near the end)
        { x: 1560, y: 138, w: 140, h: 12, kind: "stone" },
      ],
      coins: [
        { x: 172, y: 101, taken: false },
        { x: 212, y: 81, taken: false },
        { x: 252, y: 61, taken: false },
        { x: 632, y: 108, taken: false },
        { x: 702, y: 93, taken: false },
        { x: 762, y: 78, taken: false },
        { x: 1100, y: 132, taken: false },
        { x: 1140, y: 132, taken: false },
        { x: 1180, y: 132, taken: false },
      ],
      enemies: [
        { x: 300, y: 134, w: 14, h: 14, vx: -22, alive: true },
        { x: 760, y: 134, w: 14, h: 14, vx: -18, alive: true },
        { x: 980, y: 134, w: 14, h: 14, vx: -20, alive: true },
        { x: 1400, y: 134, w: 14, h: 14, vx: -26, alive: true },
      ],
      goal: { x: 1624, y: 80, w: 68, h: 70, kind: "castle" },
      deco: {
        clouds: [
          { x: 120, y: 24 },
          { x: 510, y: 18 },
          { x: 890, y: 26 },
          { x: 1240, y: 20 },
        ],
        trees: [
          { x: 70, y: 150 },
          { x: 560, y: 150 },
          { x: 920, y: 150 },
        ],
      },
    },
  ];

  // ---------- Entities ----------
  function createPlayer(x, y) {
    return {
      x,
      y,
      w: 12,
      h: 16,
      vx: 0,
      vy: 0,
      onGround: false,
      facing: 1,
      coins: 0,
      hearts: 3,
      invuln: 0,
      bounceLock: 0,
      // Jumping
      jumpsMax: 2, // double jump
      jumpsLeft: 2,
    };
  }

  function createBoss(x, y) {
    return {
      x,
      y,
      w: 28,
      h: 24,
      vx: 26,
      vy: 0,
      onGround: false,
      hp: 3,
      alive: true,
      stunned: 0,
    };
  }

  // ---------- Game state ----------
  let scene = Scene.NAME;
  let playerName = "Pemain";

  let levelIndex = 0;
  let level = null;
  let cameraX = 0;

  let player = null;
  let boss = null;
  let particles = [];

  let dialogue = null;

  // Short "Mario cheering" messages during gameplay.
  let cheerText = "";
  let cheerTimer = 0;
  let cheerCooldown = 0;

  function sayCheer(template, { duration = 1.4, force = false } = {}) {
    if (!force) {
      if (cheerTimer > 0) return;
      if (cheerCooldown > 0) return;
    }
    cheerText = template.replaceAll("{name}", playerName);
    cheerTimer = duration;
    // Make cheers not too spammy.
    cheerCooldown = 4.0;
  }

  function randomCheer() {
    const options = [
      "Semangat sayang, {name}!",
      "Kamu hebat sayang, {name}!",
      "Behh cewe gw jago bangett, {name}!",
      "Ati ati bub, {name}!",
      "Gas terus sayang, {name}!",
    ];
    sayCheer(options[Math.floor(Math.random() * options.length)]);
  }

  function resetLevel(idx) {
    levelIndex = idx;
    // Deep clone level template so coins/enemies can mutate per run.
    // JSON clone is enough here (plain data only).
    level = JSON.parse(JSON.stringify(LEVELS[levelIndex]));
    player = createPlayer(level.spawn.x, level.spawn.y);
    cameraX = 0;
    boss = null;
    particles = [];
  }

  function restartFromCheckpoint() {
    player.x = level.checkpoint.x;
    player.y = level.checkpoint.y;
    player.vx = 0;
    player.vy = 0;
    player.invuln = 1.2;
  }

  // ---------- Overlay logic ----------
  nameInput.value = "";
  nameInput.focus();

  nameForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const val = (nameInput.value || "").trim();
    playerName = val ? val.slice(0, 16) : "Pemain";
    overlay.style.display = "none";

    // Intro dialogue
    dialogue = createDialogue(
      [
        `Hi ${playerName}!`,
        "Aku adalah Mario.",
        "Aku adalah utusan dari Raja Yusup untuk menumpas kejahatan di dunia ini.",
        "Ayo kita mulai petualangan!",
        "(Tekan Space untuk lanjut...)",
      ],
      { skippable: true, speed: 48 }
    );
    scene = Scene.INTRO;
    resetLevel(0);
  });

  // ---------- Rendering: pixel art primitives ----------
  function drawPixelRect(x, y, w, h, c1, c2) {
    bctx.fillStyle = c1;
    bctx.fillRect(x, y, w, h);
    if (c2) {
      bctx.fillStyle = c2;
      bctx.fillRect(x, y, w, 2);
      bctx.fillRect(x, y, 2, h);
    }
  }

  function drawCloud(x, y) {
    drawPixelRect(x, y + 2, 16, 6, "#e8fbff");
    drawPixelRect(x + 4, y, 18, 8, "#f6feff");
    drawPixelRect(x + 14, y + 2, 14, 6, "#e8fbff");
    // little shadow
    drawPixelRect(x + 2, y + 8, 22, 2, "rgba(0,0,0,0.08)");
  }

  function drawTree(x, groundY) {
    // trunk
    drawPixelRect(x + 8, groundY - 22, 4, 22, "#7a4b2a", "#a96a3a");
    // leaves
    drawPixelRect(x, groundY - 34, 20, 14, "#36c36c", "#5ff2a5");
    drawPixelRect(x + 2, groundY - 42, 16, 10, "#2faf60", "#5ff2a5");
  }

  function drawCastle(x, y) {
    // simple pixel castle
    drawPixelRect(x, y + 22, 60, 34, "#c5cbd6", "#f3f6ff");
    drawPixelRect(x + 6, y + 10, 48, 12, "#c5cbd6", "#f3f6ff");
    drawPixelRect(x + 10, y, 10, 10, "#c5cbd6", "#f3f6ff");
    drawPixelRect(x + 40, y, 10, 10, "#c5cbd6", "#f3f6ff");
    // door
    drawPixelRect(x + 26, y + 34, 8, 22, "#5b3a2a", "#8a5a3b");
    // window
    drawPixelRect(x + 14, y + 30, 6, 6, "#2b1b00", "#3b2a12");
    drawPixelRect(x + 40, y + 30, 6, 6, "#2b1b00", "#3b2a12");
    // flag
    drawPixelRect(x + 30, y - 6, 2, 14, "#2b1b00");
    drawPixelRect(x + 32, y - 6, 10, 6, "#ff4a6a", "#ffd54a");
  }

  function drawPlayer(p) {
    // tiny pixel "Mario-like": hat + shirt + pants
    const x = Math.floor(p.x - cameraX);
    const y = Math.floor(p.y);
    // body
    drawPixelRect(x + 2, y + 6, 8, 8, "#ff3b3b", "#ffd54a"); // shirt
    drawPixelRect(x + 2, y + 12, 8, 4, "#2a59ff", "#7cc6ff"); // pants
    // head
    drawPixelRect(x + 3, y + 2, 6, 5, "#ffcc9e", "#fff3d6");
    // hat
    drawPixelRect(x + 2, y, 8, 3, "#d81c1c", "#ffd54a");
    // eye
    drawPixelRect(x + (p.facing > 0 ? 7 : 4), y + 4, 1, 1, "#1a1020");
    // shoe
    drawPixelRect(x + 2, y + 15, 4, 1, "#2b1b00");
    drawPixelRect(x + 6, y + 15, 4, 1, "#2b1b00");

    // invuln blink
    if (p.invuln > 0 && Math.floor(performance.now() / 120) % 2 === 0) {
      drawPixelRect(x, y, p.w, p.h, "rgba(255,255,255,0.20)");
    }
  }

  function drawEnemy(e) {
    const x = Math.floor(e.x - cameraX);
    const y = Math.floor(e.y);
    // cute blob
    drawPixelRect(x, y + 4, e.w, e.h - 4, "#7b3cff", "#caa6ff");
    drawPixelRect(x + 2, y + 2, e.w - 4, 4, "#a16bff", "#e9dbff");
    // eyes
    drawPixelRect(x + 4, y + 8, 2, 2, "#1a1020");
    drawPixelRect(x + 9, y + 8, 2, 2, "#1a1020");
    // feet
    drawPixelRect(x + 2, y + 13, 4, 1, "#2b1b00");
    drawPixelRect(x + 8, y + 13, 4, 1, "#2b1b00");
  }

  function drawBoss(b) {
    const x = Math.floor(b.x - cameraX);
    const y = Math.floor(b.y);
    // bigger "evil" with crown
    drawPixelRect(x, y + 6, b.w, b.h - 6, "#151515", "#b21b1b");
    drawPixelRect(x + 2, y + 2, b.w - 4, 6, "#2b2b2b", "#ff4a6a");
    // eyes
    drawPixelRect(x + 7, y + 12, 3, 3, "#ff4a6a");
    drawPixelRect(x + 18, y + 12, 3, 3, "#ff4a6a");
    drawPixelRect(x + 8, y + 13, 1, 1, "#1a1020");
    drawPixelRect(x + 19, y + 13, 1, 1, "#1a1020");
    // crown
    drawPixelRect(x + 9, y, 10, 3, "#ffd54a", "#fff3d6");
    drawPixelRect(x + 9, y - 2, 2, 2, "#ffd54a", "#fff3d6");
    drawPixelRect(x + 17, y - 2, 2, 2, "#ffd54a", "#fff3d6");
    // hp pips on body
    for (let i = 0; i < 3; i++) {
      const c = i < b.hp ? "#ffd54a" : "rgba(255,255,255,0.18)";
      drawPixelRect(x + 6 + i * 6, y + 20, 4, 2, c);
    }

    if (b.stunned > 0 && Math.floor(performance.now() / 90) % 2 === 0) {
      drawPixelRect(x, y, b.w, b.h, "rgba(255,255,255,0.18)");
    }
  }

  function drawCoin(c) {
    const x = Math.floor(c.x - cameraX);
    const y = Math.floor(c.y);
    // shimmer
    drawPixelRect(x, y, 6, 6, "#ffd54a", "#fff3d6");
    drawPixelRect(x + 2, y + 1, 2, 4, "#fff3d6");
  }

  function drawTile(s) {
    const x = Math.floor(s.x - cameraX);
    const y = Math.floor(s.y);
    if (s.kind === "ground") {
      drawPixelRect(x, y, s.w, s.h, "#38b764", "#5ff2a5");
      // dirt
      drawPixelRect(x, y + 10, s.w, s.h - 10, "#8a5a3b", "#b67a52");
      // little speckles
      bctx.fillStyle = "rgba(0,0,0,0.15)";
      for (let i = 0; i < Math.floor(s.w / 18); i++) {
        bctx.fillRect(x + 6 + i * 18, y + 18, 2, 2);
      }
    } else if (s.kind === "block") {
      drawPixelRect(x, y, s.w, s.h, "#ffb73a", "#fff3d6");
      bctx.fillStyle = "rgba(0,0,0,0.15)";
      bctx.fillRect(x + 6, y + 3, s.w - 12, s.h - 6);
    } else if (s.kind === "pipe") {
      drawPixelRect(x, y, s.w, s.h, "#25a9ff", "#7cc6ff");
      drawPixelRect(x - 2, y - 6, s.w + 4, 8, "#25a9ff", "#b7f0ff");
      bctx.fillStyle = "rgba(0,0,0,0.12)";
      bctx.fillRect(x + 4, y + 6, 4, s.h - 10);
    } else if (s.kind === "stone") {
      drawPixelRect(x, y, s.w, s.h, "#c5cbd6", "#f3f6ff");
      bctx.fillStyle = "rgba(0,0,0,0.15)";
      for (let i = 0; i < Math.floor(s.w / 16); i++) {
        bctx.fillRect(x + 6 + i * 16, y + 4, 4, 2);
      }
    }
  }

  function drawFlag(goal) {
    const x = Math.floor(goal.x - cameraX);
    const y = Math.floor(goal.y);
    drawPixelRect(x + 8, y - 10, 2, goal.h + 10, "#2b1b00");
    drawPixelRect(x + 10, y, 14, 8, "#ff4a6a", "#ffd54a");
    drawPixelRect(x + 4, y + goal.h - 2, 16, 2, "rgba(0,0,0,0.2)");
  }

  // ---------- UI / Dialogue box ----------
  function fitTextToWidth(text, maxWidthPx, ellipsis = "…") {
    if (bctx.measureText(text).width <= maxWidthPx) return text;
    let t = text;
    while (t.length > 0 && bctx.measureText(t + ellipsis).width > maxWidthPx) {
      t = t.slice(0, -1);
    }
    return t.length ? t + ellipsis : ellipsis;
  }

  function drawDialogueBox(text, { speaker = "Mario", hint = "Space: lanjut" } = {}) {
    const pad = 8;
    const boxH = 66; // taller so long Indonesian text doesn't get cut
    const x = pad;
    const y = VIRTUAL_H - boxH - pad;
    const w = VIRTUAL_W - pad * 2;
    const h = boxH;

    // outer border (pixel RPG style)
    bctx.fillStyle = "rgba(0,0,0,0.55)";
    bctx.fillRect(x - 2, y - 2, w + 4, h + 4);
    bctx.fillStyle = "rgba(255,255,255,0.90)";
    bctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    bctx.fillStyle = "rgba(18, 26, 51, 0.96)";
    bctx.fillRect(x, y, w, h);

    // header
    bctx.fillStyle = "rgba(255,213,74,0.95)";
    bctx.fillRect(x + 6, y + 6, 86, 12);
    bctx.fillStyle = "#2b1b00";
    bctx.font = "8px monospace";
    bctx.fillText(speaker, x + 10, y + 15);

    // wrap text (simple)
    const maxWidth = w - 14;
    const words = text.split(" ");
    const lines = [];
    let line = "";
    for (const word of words) {
      const test = line ? line + " " + word : word;
      if (bctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);

    bctx.fillStyle = "#e9f1ff";
    bctx.font = "9px monospace";
    const maxLines = 4;
    for (let i = 0; i < Math.min(maxLines, lines.length); i++) {
      let toDraw = lines[i];
      // If overflow, ellipsize last visible line
      if (i === maxLines - 1 && lines.length > maxLines) {
        toDraw = fitTextToWidth(toDraw + " " + lines[i + 1], maxWidth);
      }
      bctx.fillText(toDraw, x + 8, y + 30 + i * 10);
    }

    // hint
    bctx.fillStyle = "rgba(233,241,255,0.75)";
    bctx.font = "8px monospace";
    bctx.fillText(hint, x + w - 86, y + h - 10);
  }

  function drawHUD() {
    // Top-left: coins & hearts
    const x = 8;
    const y = 8;
    bctx.fillStyle = "rgba(0,0,0,0.35)";
    bctx.fillRect(x - 4, y - 4, 140, 18);
    bctx.fillStyle = "rgba(255,255,255,0.85)";
    bctx.fillRect(x - 3, y - 3, 140, 18);
    bctx.fillStyle = "rgba(17,26,51,0.92)";
    bctx.fillRect(x - 2, y - 2, 140, 18);

    // coin icon
    drawPixelRect(x, y, 8, 8, "#ffd54a", "#fff3d6");
    bctx.fillStyle = "#e9f1ff";
    bctx.font = "9px monospace";
    bctx.fillText(`x ${player.coins}`, x + 12, y + 8);

    // hearts (simple)
    for (let i = 0; i < 3; i++) {
      const hx = x + 56 + i * 14;
      const c = i < player.hearts ? "#ff4a6a" : "rgba(255,255,255,0.18)";
      drawPixelRect(hx, y + 1, 10, 6, c, "#fff3d6");
      drawPixelRect(hx + 2, y - 1, 6, 4, c, "#fff3d6");
    }
  }

  // ---------- Particles ----------
  function spawnParticles(x, y, n, palette) {
    for (let i = 0; i < n; i++) {
      particles.push({
        x,
        y,
        vx: (Math.random() * 2 - 1) * 55,
        vy: -Math.random() * 80 - 20,
        life: Math.random() * 0.6 + 0.4,
        c: palette[i % palette.length],
      });
    }
  }

  function updateParticles(dt) {
    for (const p of particles) {
      p.vy += 160 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt;
    }
    particles = particles.filter((p) => p.life > 0);
  }

  function drawParticles() {
    for (const p of particles) {
      const x = Math.floor(p.x - cameraX);
      const y = Math.floor(p.y);
      drawPixelRect(x, y, 2, 2, p.c);
    }
  }

  function updateCheers(dt) {
    if (cheerCooldown > 0) cheerCooldown -= dt;
    if (cheerTimer > 0) cheerTimer -= dt;

    // Occasional idle cheer during gameplay
    if (scene === Scene.PLAYING || scene === Scene.BOSS) {
      // Low chance per second; dt-scaled
      const chancePerSec = 0.015; // ~ once every 66s on average
      if (Math.random() < chancePerSec * dt) randomCheer();
    }
  }

  function drawCheerBox() {
    if (!cheerText || cheerTimer <= 0) return;

    const pad = 8;
    const x = pad;
    const y = 46;
    const w = VIRTUAL_W - pad * 2;
    const h = 22;

    bctx.fillStyle = "rgba(0,0,0,0.45)";
    bctx.fillRect(x - 2, y - 2, w + 4, h + 4);
    bctx.fillStyle = "rgba(255,255,255,0.90)";
    bctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    bctx.fillStyle = "rgba(17,26,51,0.94)";
    bctx.fillRect(x, y, w, h);

    bctx.fillStyle = "#ffd54a";
    bctx.font = "8px monospace";
    bctx.fillText("Mario", x + 6, y + 9);

    bctx.fillStyle = "#e9f1ff";
    bctx.font = "9px monospace";
    const maxWidth = w - 54;
    bctx.fillText(fitTextToWidth(cheerText, maxWidth), x + 48, y + 15);
  }

  // ---------- Gameplay update ----------
  const GRAVITY = 260;
  const MOVE_SPEED = 86; // lebih jauh saat lompat (lebih cepat horizontal)
  const JUMP_V = 132; // sedikit lebih tinggi
  // Make jumping easier on phone:
  // - Jump buffer: if player taps slightly before landing, jump will still trigger.
  // - Coyote time: if player taps slightly after leaving ledge, jump will still trigger.
  const JUMP_BUFFER_SEC = 0.12;
  const COYOTE_SEC = 0.12;
  let jumpBuffer = 0;
  let coyote = 0;

  function updatePlayer(dt) {
    // Horizontal input
    let ax = 0;
    if (leftDown()) ax -= 1;
    if (rightDown()) ax += 1;
    player.vx = ax * MOVE_SPEED;
    if (ax !== 0) player.facing = Math.sign(ax);

    // Buffer jump input
    if (jumpPressedThisFrame()) jumpBuffer = JUMP_BUFFER_SEC;
    if (jumpBuffer > 0) jumpBuffer -= dt;

    // Gravity
    player.vy += GRAVITY * dt;

    // Move + collide
    moveAndCollide(player, level.solids, dt);

    // Update coyote timer after collisions
    if (player.onGround) {
      coyote = COYOTE_SEC;
      player.jumpsLeft = player.jumpsMax; // refill jumps when grounded
    }
    else coyote = Math.max(0, coyote - dt);

    // Consume buffered jump if allowed (ground, coyote, or post-bounce)
    if (jumpBuffer > 0) {
      if (player.onGround || coyote > 0) {
        player.vy = -JUMP_V;
        player.onGround = false;
        coyote = 0;
        jumpBuffer = 0;
        player.jumpsLeft = Math.max(0, player.jumpsLeft - 1);
      } else if (player.bounceLock > 0) {
        player.vy = -JUMP_V * 0.9;
        player.bounceLock = 0;
        jumpBuffer = 0;
        player.jumpsLeft = Math.max(0, player.jumpsLeft - 1);
      } else if (player.jumpsLeft > 0) {
        // double jump in mid-air
        player.vy = -JUMP_V * 0.92;
        jumpBuffer = 0;
        player.jumpsLeft = Math.max(0, player.jumpsLeft - 1);
      }
    }

    // Fell into a gap
    if (player.y > 220) {
      player.hearts -= 1;
      if (player.hearts <= 0) {
        // Soft restart level
        resetLevel(levelIndex);
      } else {
        restartFromCheckpoint();
      }
    }

    // Invulnerability timer
    if (player.invuln > 0) player.invuln -= dt;
    if (player.bounceLock > 0) player.bounceLock -= dt;
  }

  function updateEnemies(dt) {
    for (const e of level.enemies) {
      if (!e.alive) continue;
      // simple walker
      e.vy = (e.vy ?? 0) + GRAVITY * dt;
      const ent = { ...e, onGround: false };
      ent.x += e.vx * dt;
      // collide x with solids
      for (const s of level.solids) {
        if (!aabbIntersect(ent, s)) continue;
        if (e.vx > 0) ent.x = s.x - ent.w;
        else ent.x = s.x + s.w;
        e.vx *= -1;
      }
      e.x = ent.x;

      // y
      ent.x = e.x;
      ent.y = e.y + e.vy * dt;
      ent.onGround = false;
      for (const s of level.solids) {
        if (!aabbIntersect(ent, s)) continue;
        if (e.vy > 0) {
          ent.y = s.y - ent.h;
          e.vy = 0;
          ent.onGround = true;
        } else if (e.vy < 0) {
          ent.y = s.y + s.h;
          e.vy = 0;
        }
      }
      e.y = ent.y;

      // turn around at platform edges (cheap): look one pixel ahead downwards
      if (ent.onGround) {
        const probe = {
          x: e.x + (e.vx > 0 ? e.w + 1 : -1),
          y: e.y + e.h + 1,
          w: 1,
          h: 1,
        };
        let supported = false;
        for (const s of level.solids) {
          if (aabbIntersect(probe, s)) {
            supported = true;
            break;
          }
        }
        if (!supported) e.vx *= -1;
      }

      // player collision
      if (aabbIntersect(player, e)) {
        const playerBottom = player.y + player.h;
        const enemyTop = e.y;
        const falling = player.vy > 20;
        if (falling && playerBottom - enemyTop < 8) {
          // stomp
          e.alive = false;
          player.vy = -JUMP_V * 0.65;
          player.bounceLock = 0.18;
          spawnParticles(e.x + e.w / 2, e.y + e.h / 2, 12, ["#ffd54a", "#ff4a6a", "#5ff2a5"]);
          sayCheer(`Kamu hebat sayang, {name}!`);
        } else if (player.invuln <= 0) {
          player.hearts -= 1;
          player.invuln = 1.0;
          spawnParticles(player.x + player.w / 2, player.y + player.h / 2, 10, ["#ff4a6a", "#ffd54a"]);
          sayCheer("Ati ati bub, {name}!", { force: true, duration: 1.8 });
          if (player.hearts <= 0) resetLevel(levelIndex);
          else restartFromCheckpoint();
        }
      }
    }
  }

  function updateCoins() {
    for (const c of level.coins) {
      if (c.taken) continue;
      const hit = {
        x: c.x,
        y: c.y,
        w: 6,
        h: 6,
      };
      if (aabbIntersect(player, hit)) {
        c.taken = true;
        player.coins += 1;
        spawnParticles(c.x + 3, c.y + 3, 8, ["#ffd54a", "#fff3d6"]);
        sayCheer("Semangat sayang, {name}!");
      }
    }
  }

  function updateCamera() {
    // follow player, clamp to level bounds
    const target = player.x - VIRTUAL_W * 0.45;
    cameraX = clamp(target, 0, Math.max(0, level.width - VIRTUAL_W));
  }

  // ---------- Boss arena ----------
  const BOSS_ARENA = {
    x: 120,
    y: 0,
    w: 520,
    h: 180,
  };

  function setupBossFight() {
    // Simple fixed arena
    scene = Scene.BOSS;
    cameraX = 0;
    player.x = 60;
    player.y = 90;
    player.vx = 0;
    player.vy = 0;
    player.invuln = 0.8;

    boss = createBoss(260, 110);
    // Arena solids
    level = {
      name: "Boss Arena",
      width: BOSS_ARENA.w,
      spawn: { x: 60, y: 90 },
      checkpoint: { x: 60, y: 90 },
      solids: [
        { x: 0, y: 150, w: BOSS_ARENA.w, h: 40, kind: "stone" },
        { x: 0, y: 0, w: 8, h: 180, kind: "stone" },
        { x: BOSS_ARENA.w - 8, y: 0, w: 8, h: 180, kind: "stone" },
        // two small platforms
        { x: 140, y: 114, w: 48, h: 10, kind: "block" },
        { x: 350, y: 104, w: 48, h: 10, kind: "block" },
      ],
      coins: [],
      enemies: [],
      goal: null,
      deco: { clouds: [{ x: 40, y: 20 }, { x: 220, y: 18 }, { x: 400, y: 24 }], trees: [] },
    };
    particles = [];
  }

  function updateBoss(dt) {
    if (!boss || !boss.alive) return;

    if (boss.stunned > 0) boss.stunned -= dt;

    // Movement
    if (boss.stunned <= 0) {
      boss.vx = clamp(boss.vx, -45, 45);
    } else {
      boss.vx *= 0.94;
    }

    // Slightly speed up when lower HP
    const speed = 22 + (3 - boss.hp) * 10;
    if (boss.stunned <= 0) boss.vx = Math.sign(boss.vx || 1) * speed;

    boss.vy += GRAVITY * dt;
    moveAndCollide(boss, level.solids, dt);

    // Turn around at walls
    if (boss.x < 10) boss.vx = Math.abs(boss.vx);
    if (boss.x + boss.w > BOSS_ARENA.w - 10) boss.vx = -Math.abs(boss.vx);

    // Player collision
    if (aabbIntersect(player, boss)) {
      const playerBottom = player.y + player.h;
      const bossTop = boss.y;
      const falling = player.vy > 20;
      if (falling && playerBottom - bossTop < 10 && boss.stunned <= 0) {
        boss.hp -= 1;
        boss.stunned = 0.6;
        player.vy = -JUMP_V * 0.75;
        player.bounceLock = 0.2;
        spawnParticles(boss.x + boss.w / 2, boss.y + 6, 18, ["#ffd54a", "#ff4a6a", "#7cc6ff"]);
        sayCheer("Kamu hebat sayang, {name}!", { force: true, duration: 1.8 });

        if (boss.hp <= 0) {
          boss.alive = false;
          spawnParticles(boss.x + boss.w / 2, boss.y + boss.h / 2, 60, ["#ffd54a", "#ff4a6a", "#5ff2a5", "#7cc6ff"]);
          // Victory animation -> ending dialogue
          setTimeout(() => {
            dialogue = createDialogue(
              [
                "Maaf atas keasalanku tuan putri.",
                "Tidak sepharusnya kalo gw ngrasain lu harus juga ngrasain.",
                "Karna hubungan bukan ajang buat balas dendam tetapi tepat untuk pulang. ;3",
                "Semangat ya sayang, {name}.",
                "Maafin Yusup yaa, dia emang kek bocil blm puber dah.",
                "Teruss kalo ada apa-apa cerita ke Ucup aja…",
                "atau kek Yusuf Maulana—katanya dia pengen jadi tempat buat pulang jiakhh.",
                "Makasihh ya udah mau ngertiin Yusup…",
                "terus katanya Yusup mau minta maaf buat nagis,",
                "tapi dia sayang banget kok sama {name}.",
                "Makasihh ya sayangkuu… muahhh sekebon.",
                "(Tekan Space...)",
              ],
              { skippable: true, speed: 44 }
            );
            scene = Scene.ENDING;
          }, 600);
        }
      } else if (player.invuln <= 0) {
        player.hearts -= 1;
        player.invuln = 1.0;
        spawnParticles(player.x + player.w / 2, player.y + player.h / 2, 12, ["#ff4a6a", "#ffd54a"]);
        if (player.hearts <= 0) {
          // restart boss
          player.hearts = 3;
          setupBossFight();
        } else {
          restartFromCheckpoint();
        }
      }
    }
  }

  // ---------- Scene transitions ----------
  function updatePlaying(dt) {
    // Restart key
    if (isDown("r")) resetLevel(levelIndex);

    updatePlayer(dt);
    updateEnemies(dt);
    updateCoins();
    updateParticles(dt);
    updateCheers(dt);
    updateCamera();

    // Goal check
    if (level.goal && aabbIntersect(player, level.goal)) {
      if (levelIndex === 0) {
        resetLevel(1);
      } else {
        // Castle scene before boss
        dialogue = createDialogue(
          [
            "Selamat sayangkuu dah sampee akhirr.",
            "Sekarang lawan bos jelek itu terus selamatkan Ucup lalu nikahi dia.",
            "(Tekan Space untuk mulai boss fight...)",
          ],
          { skippable: true, speed: 44 }
        );
        scene = Scene.CASTLE;
      }
    }
  }

  // ---------- Drawing ----------
  function clearSky() {
    // sky gradient
    const g = bctx.createLinearGradient(0, 0, 0, VIRTUAL_H);
    g.addColorStop(0, "#7cc6ff");
    g.addColorStop(1, "#cfeeff");
    bctx.fillStyle = g;
    bctx.fillRect(0, 0, VIRTUAL_W, VIRTUAL_H);
  }

  function drawWorld() {
    clearSky();

    // Background deco
    for (const c of level.deco?.clouds ?? []) drawCloud(Math.floor(c.x - cameraX * 0.35), c.y);
    for (const t of level.deco?.trees ?? []) drawTree(Math.floor(t.x - cameraX * 0.7), t.y);

    // Level label
    bctx.fillStyle = "rgba(0,0,0,0.25)";
    bctx.fillRect(8, 28, 220, 12);
    bctx.fillStyle = "rgba(255,255,255,0.92)";
    bctx.font = "8px monospace";
    bctx.fillText(level.name ?? "", 12, 37);

    // Solids
    for (const s of level.solids) drawTile(s);

    // Goal
    if (level.goal?.kind === "flag") drawFlag(level.goal);
    if (level.goal?.kind === "castle") drawCastle(Math.floor(level.goal.x - cameraX - 8), Math.floor(level.goal.y - 14));

    // Coins
    for (const c of level.coins) if (!c.taken) drawCoin(c);

    // Enemies
    for (const e of level.enemies) if (e.alive) drawEnemy(e);

    // Particles
    drawParticles();

    // Player & boss
    drawPlayer(player);
    if (scene === Scene.BOSS && boss && boss.alive) drawBoss(boss);

    // HUD
    drawHUD();
    drawCheerBox();
  }

  function drawEndingUcup() {
    // Ucup appears as cute sprite near player
    const ux = Math.floor(230 - cameraX);
    const uy = 126;
    // body
    drawPixelRect(ux, uy, 12, 14, "#ffd0e0", "#fff3d6");
    drawPixelRect(ux + 2, uy + 3, 8, 6, "#ff4a6a", "#fff3d6"); // shirt
    drawPixelRect(ux + 2, uy + 10, 8, 4, "#7cc6ff", "#e8fbff"); // pants
    // head
    drawPixelRect(ux + 2, uy - 6, 8, 6, "#ffcc9e", "#fff3d6");
    // hair
    drawPixelRect(ux + 2, uy - 8, 8, 2, "#2b1b00", "#3b2a12");
    // eyes
    drawPixelRect(ux + 4, uy - 4, 1, 1, "#1a1020");
    drawPixelRect(ux + 7, uy - 4, 1, 1, "#1a1020");
  }

  function drawFlower(x, y, petal = "#ff4a6a", center = "#ffd54a", leaf = "#5ff2a5") {
    // tiny pixel flower (7x7-ish)
    drawPixelRect(x + 2, y + 3, 3, 1, petal);
    drawPixelRect(x + 3, y + 2, 1, 3, petal);
    drawPixelRect(x + 3, y + 3, 1, 1, center);
    drawPixelRect(x + 3, y + 4, 1, 2, leaf);
    drawPixelRect(x + 2, y + 5, 1, 1, leaf);
    drawPixelRect(x + 4, y + 5, 1, 1, leaf);
  }

  function drawEndingFlowers() {
    // sprinkle some flowers near the dialogue area
    const baseY = VIRTUAL_H - 66 - 10;
    const xs = [16, 36, 56, 260, 280, 300];
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      const y = baseY + (i % 2) * 6;
      const palettes = [
        ["#ff4a6a", "#ffd54a", "#5ff2a5"],
        ["#caa6ff", "#fff3d6", "#5ff2a5"],
        ["#7cc6ff", "#ffd54a", "#5ff2a5"],
      ];
      const p = palettes[i % palettes.length];
      drawFlower(x, y, p[0], p[1], p[2]);
    }
  }

  // ---------- Main loop ----------
  let last = performance.now();
  function frame(now) {
    const dt = clamp((now - last) / 1000, 0, 1 / 20);
    last = now;

    bctx.imageSmoothingEnabled = false;
    bctx.clearRect(0, 0, VIRTUAL_W, VIRTUAL_H);

    if (scene === Scene.NAME) {
      // Just show a cozy idle screen while overlay is visible.
      clearSky();
      drawCloud(60, 26);
      drawCloud(160, 18);
      drawTree(40, 150);
      drawTree(100, 150);
      drawTree(260, 150);
      drawPixelRect(0, 150, VIRTUAL_W, 40, "#38b764", "#5ff2a5");
      drawPixelRect(0, 160, VIRTUAL_W, 30, "#8a5a3b", "#b67a52");

      drawDialogueBox("Masukkan nama kamu dulu ya!", { speaker: "System", hint: "Isi form di atas" });
    } else if (scene === Scene.INTRO) {
      // show level background + dialogue
      drawWorld();
      dialogue.update(dt);
      drawDialogueBox(dialogue.visibleText(), { speaker: "Mario", hint: "Space: lanjut" });
      if (jumpPressedThisFrame() || isDown("enter")) dialogue.advance();
      if (dialogue.done()) scene = Scene.PLAYING;
    } else if (scene === Scene.PLAYING) {
      updatePlaying(dt);
      drawWorld();
    } else if (scene === Scene.CASTLE) {
      // freeze in front of castle
      updateParticles(dt);
      drawWorld();
      dialogue.update(dt);
      drawDialogueBox(dialogue.visibleText(), { speaker: "Mario", hint: "Space: lanjut" });
      if (jumpPressedThisFrame() || isDown("enter")) dialogue.advance();
      if (dialogue.done()) setupBossFight();
    } else if (scene === Scene.BOSS) {
      updatePlayer(dt);
      updateBoss(dt);
      updateParticles(dt);
      updateCheers(dt);
      cameraX = 0;
      drawWorld();

      // boss title bar
      bctx.fillStyle = "rgba(0,0,0,0.35)";
      bctx.fillRect(8, 48, 120, 12);
      bctx.fillStyle = "rgba(255,255,255,0.92)";
      bctx.font = "8px monospace";
      bctx.fillText("BOSS: Raja Jahat", 12, 57);
    } else if (scene === Scene.ENDING) {
      updateParticles(dt);
      // reuse boss arena world for ending cutscene
      cameraX = 0;
      drawWorld();
      drawEndingUcup();
      drawEndingFlowers();
      dialogue.update(dt);
      drawDialogueBox(dialogue.visibleText(), { speaker: "Ucup", hint: "Space: lanjut" });
      if (jumpPressedThisFrame() || isDown("enter")) dialogue.advance();
      if (dialogue.done()) scene = Scene.TAMAT;
    } else if (scene === Scene.TAMAT) {
      clearSky();
      drawCastle(130, 66);
      drawTree(44, 150);
      drawTree(254, 150);
      drawPixelRect(0, 150, VIRTUAL_W, 40, "#38b764", "#5ff2a5");
      drawPixelRect(0, 160, VIRTUAL_W, 30, "#8a5a3b", "#b67a52");

      bctx.fillStyle = "rgba(0,0,0,0.55)";
      bctx.fillRect(60, 60, 200, 60);
      bctx.fillStyle = "rgba(255,255,255,0.92)";
      bctx.fillRect(61, 61, 198, 58);
      bctx.fillStyle = "rgba(17,26,51,0.95)";
      bctx.fillRect(62, 62, 196, 56);
      bctx.fillStyle = "#ffd54a";
      bctx.font = "20px monospace";
      bctx.fillText("TAMAT", 120, 98);
      bctx.fillStyle = "rgba(233,241,255,0.85)";
      bctx.font = "9px monospace";
      bctx.fillText(`Terima kasih, ${playerName}!`, 96, 116);
      bctx.fillText("Refresh page untuk main lagi.", 86, 130);
    }

    blitBufferToScreen();
    requestAnimationFrame(frame);
  }

  // Start
  requestAnimationFrame(frame);
})();

