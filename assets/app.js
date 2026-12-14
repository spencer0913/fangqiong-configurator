import * as THREE from 'three';
import { OrbitControls } from '../vendor/OrbitControls.js';
import { RoomEnvironment } from '../vendor/RoomEnvironment.js';
import { unzipSync, zipSync } from '../vendor/fflate.js';

/* ------------------------------------------------------------------ 基础 */
const $ = (sel) => document.querySelector(sel);
const canvas = $('#stage');
const wrap = $('#stageWrap');
const tooltip = $('#tooltip');
const MODEL_KEY = 'fangqiong-model-v1';
const designKey = () => `fangqiong-design-v1:${currentModelId}`;
const presetsKey = () => `fangqiong-presets-v1:${currentModelId}`;
const MAX_CUSTOM_PRESETS = 8;
const ACCENT = '#ffcf66';

const S = {
  parts: [],            // 零件元数据 + three 对象
  byId: new Map(),
  colors: {},           // id -> #RRGGBB
  hidden: new Set(),
  selected: new Set(),
  hovered: null,
  explode: 0,
  explodeTarget: 0,
  presetId: null,
  colorFilter: null,    // 零件清单的颜色筛选（null = 全部）
  rows: new Map(),
  meshBuffer: null,
  sourceZip: null,
  display: [],          // 展示件（银管），爆炸时隐藏
  undo: [],
  redo: [],
  dragging: false,
};

/* ------------------------------------------------------------------ 渲染器 */
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(38, 1, 1, 12000);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.075;
controls.rotateSpeed = 0.85;
controls.panSpeed = 0.8;
controls.zoomSpeed = 0.9;
controls.minDistance = 60;
controls.maxDistance = 4200;
controls.maxPolarAngle = Math.PI * 0.62;

// 影棚环境反射
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.5;

const hemi = new THREE.HemisphereLight(0xdfe9ff, 0x1a1e26, 0.45);
scene.add(hemi);

const key = new THREE.DirectionalLight(0xfff8ee, 2.15);
key.position.set(420, 760, 560);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.bias = -0.0012;
key.shadow.normalBias = 2.5;
key.shadow.camera.near = 100;
key.shadow.camera.far = 3000;
scene.add(key);

const fill = new THREE.DirectionalLight(0xbdd4ff, 0.6);
fill.position.set(-620, 240, -420);
scene.add(fill);

const rim = new THREE.DirectionalLight(0xfff0d6, 0.55);
rim.position.set(-140, 180, 760);
scene.add(rim);

const group = new THREE.Group();
scene.add(group);

/* ------------------------------------------------------------------ 材质 */
const edgeMat = new THREE.LineBasicMaterial({
  color: ACCENT, transparent: true, opacity: 0.95, depthWrite: false,
});
const outlineMat = new THREE.MeshBasicMaterial({
  color: ACCENT, side: THREE.BackSide, transparent: true, opacity: 0.8, depthWrite: false,
});

const METALLIC = new Set(['#9a9897', '#ffc800', '#b8b8b8']);

function makeMaterial(hex) {
  const metal = METALLIC.has(hex.toLowerCase());
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(hex),
    roughness: metal ? 0.32 : 0.62,
    metalness: metal ? 0.72 : 0.04,
    envMapIntensity: metal ? 0.95 : 0.6,
    flatShading: !new URLSearchParams(location.search).has('smooth'),
  });
}

/* 零件表面积：方案卡片上的色块按「看得见的面积」排序，比按件数更能代表一套配色 */
function meshArea(pos, idx) {
  let area = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ax = pos[b] - pos[a], ay = pos[b + 1] - pos[a + 1], az = pos[b + 2] - pos[a + 2];
    const bx = pos[c] - pos[a], by = pos[c + 1] - pos[a + 1], bz = pos[c + 2] - pos[a + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    area += Math.hypot(cx, cy, cz) / 2;
  }
  return area;
}

/* ------------------------------------------------------------------ 载入 */
let modelMeta = null;
let palette = [];
let presets = [];               // 当前可用的方案：内置 + 自定义
let defaultPresets = [];        // 出厂内置方案，重置时用
let modelIndex = null;          // data/index.json
let currentModelId = null;
const stageProps = [];          // 随模型重建的地面 / 光池，切换时清掉

function setProgress(p, text) {
  $('#loadBar').style.width = Math.round(p * 100) + '%';
  if (text) $('#loadText').textContent = text;
}

async function boot() {
  setProgress(0.06, '读取模型清单…');
  modelIndex = await (await fetch('./data/index.json')).json();
  buildModelSwitch();
  const forced = new URLSearchParams(location.search).get('model');
  const last = localStorage.getItem(MODEL_KEY);
  const pick = (id) => modelIndex.models.some((m) => m.id === id) ? id : null;
  const id = pick(forced) || pick(last) || modelIndex.models[0].id;
  await mountModel(id);
  requestAnimationFrame(loop);
}

/* 切换 / 首次加载模型：把场景、右侧面板、方案全部重建 */
async function mountModel(id) {
  const entry = modelIndex && modelIndex.models.find((m) => m.id === id);
  if (!entry) return;
  currentModelId = id;
  try { localStorage.setItem(MODEL_KEY, id); } catch (e) { /* ignore */ }
  try {
    const url = new URL(location.href);
    url.searchParams.set('model', id);
    history.replaceState(null, '', url);
  } catch (e) { /* ignore */ }
  buildModelSwitch();

  const ld = $('#loader');
  if (ld) ld.classList.remove('done');
  setProgress(0.12, '读取零件清单…');
  await new Promise((r) => setTimeout(r, 20));

  const meta = await (await fetch(`./data/models/${id}/model.json`)).json();
  modelMeta = meta.model;
  palette = meta.palette;
  defaultPresets = JSON.parse(JSON.stringify(meta.presets));
  presets = defaultPresets.map((p) => ({ ...p, builtin: true }));
  loadCustomPresets();

  setProgress(0.34, '下载网格数据…');
  const buf = await (await fetch('./' + modelMeta.binary)).arrayBuffer();

  clearModel();
  S.meshBuffer = buf;

  setProgress(0.66, `装配 ${meta.parts.length} 个零件…`);
  await new Promise((r) => setTimeout(r, 24));

  const saved = loadSaved();
  buildParts(meta, saved);
  buildPalette();
  buildPresets();
  buildList();
  restoreDesign(saved);
  syncModelChrome();

  setProgress(1, '完成');
  resize();
  frameView(modelMeta.defaultView || 'iso', true);
  setTimeout(() => { const el = $('#loader'); if (el) el.classList.add('done'); }, 280);
}

function clearModel() {
  S.parts.forEach((p) => {
    group.remove(p.mesh);
    p.geo.dispose();
    p.material.dispose();
    if (p.outline) { group.remove(p.outline); p.outline.geometry.dispose(); }
  });
  S.parts = [];
  S.byId.clear();
  S.colors = {};
  S.hidden.clear();
  S.selected.clear();
  S.hovered = null;
  S.explode = 0;
  S.explodeTarget = 0;
  S.presetId = null;
  S.colorFilter = null;
  S.rows.clear();
  S.display = [];
  S.undo = [];
  S.redo = [];
  S.sourceZip = null;
  S.sourceZipBytes = null;
  S.meshBuffer = null;
  while (group.children.length) group.remove(group.children[0]);
  stageProps.forEach((o) => { scene.remove(o); o.geometry?.dispose(); o.material?.dispose?.(); });
  stageProps.length = 0;
  const l = $('#partList'); if (l) l.innerHTML = '';
  const pr = $('#presetList'); if (pr) pr.innerHTML = '';
  const cf = $('#colorFilter'); if (cf) cf.innerHTML = '';
  const cc = $('#currentColors'); if (cc) cc.innerHTML = '';
  if ($('#searchInput')) $('#searchInput').value = '';
  if ($('#explodeRange')) $('#explodeRange').value = '0';
}

function buildModelSwitch() {
  const box = $('#modelSwitch');
  if (!box || !modelIndex) return;
  box.innerHTML = modelIndex.models.map((m) => `
    <button class="model-chip${m.id === currentModelId ? ' active' : ''}" data-model="${m.id}"
      role="tab" aria-selected="${m.id === currentModelId}">
      <b>${m.name}</b><span>${m.partCount} 件</span>
    </button>`).join('');
}

function syncModelChrome() {
  const m = modelMeta;
  if (!m) return;
  if ($('#modelName')) $('#modelName').textContent = m.name;
  if ($('#modelEn')) $('#modelEn').textContent = (m.en || m.id).toUpperCase();
  if ($('#modelTagline')) $('#modelTagline').textContent = `${m.partCount} 件打印零件 · 逐件独立配色 · 导出 3MF`;
  document.title = `${m.name} · 零件配色器`;
}

$('#modelSwitch').addEventListener('click', (e) => {
  const chip = e.target.closest('.model-chip');
  if (!chip || chip.dataset.model === currentModelId) return;
  if ($('#loader') && !$('#loader').classList.contains('done')) return;   // 上一次还没走完
  mountModel(chip.dataset.model).catch((err) => {
    console.error(err);
    toast('切换模型失败，检查 data/models 下的数据文件');
  });
});

function buildParts(meta, saved) {
  const posCount = meta.parts.length;
  meta.parts.forEach((p, i) => {
    const pos = new Float32Array(S.meshBuffer, p.offset, p.verts * 3);
    const idx = new Uint32Array(S.meshBuffer, p.offset + p.verts * 12, p.tris * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();

    const baseline = (meta.presets[0].colors[String(p.id)] || '#cfcfcf').toLowerCase();
    const color = (saved && saved.colors && saved.colors[p.id]) || baseline;
    const mat = makeMaterial(color);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.partId = p.id;

    const part = { ...p, mesh, material: mat, geo, outline: null, baseline, area: meshArea(pos, idx) };
    S.parts.push(part);
    S.byId.set(p.id, part);
    S.colors[p.id] = color;
    group.add(mesh);
    setProgress(0.7 + 0.28 * (i / posCount), `装配零件 ${String(p.id).padStart(2, '0')} / ${posCount}`);
  });

  // 展示银管（不参与选色与导出）
  meta.display.forEach((d) => {
    const pos = new Float32Array(S.meshBuffer, d.offset, d.verts * 3);
    const idx = new Uint32Array(S.meshBuffer, d.offset + d.verts * 12, d.tris * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#b9bcc2'), roughness: 0.28, metalness: 0.95, envMapIntensity: 1.1,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.displayOnly = true;
    S.display.push(mesh);
    group.add(mesh);
  });

  // 地面：柔光池 + 接触阴影
  const floorY = -modelMeta.size[1] / 2 - 1.5;

  const cvs = document.createElement('canvas');
  cvs.width = cvs.height = 256;
  const g = cvs.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 8, 128, 128, 124);
  grad.addColorStop(0, 'rgba(255,255,255,0.85)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 256);
  const glowTex = new THREE.CanvasTexture(cvs);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(modelMeta.size[0] * 2.1, modelMeta.size[0] * 1.4),
    new THREE.MeshBasicMaterial({
      map: glowTex, transparent: true, opacity: 0.16, depthWrite: false,
      blending: THREE.AdditiveBlending, color: 0x8fb4e0,
    })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = floorY + 0.4;
  scene.add(glow);
  stageProps.push(glow);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(6000, 6000),
    new THREE.ShadowMaterial({ color: 0x000000, opacity: 0.55 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = floorY;
  floor.receiveShadow = true;
  scene.add(floor);
  stageProps.push(floor);

  const shadowCam = key.shadow.camera;
  const span = Math.max(modelMeta.size[0], modelMeta.size[1]) * 0.75;
  shadowCam.left = -span; shadowCam.right = span;
  shadowCam.top = span; shadowCam.bottom = -span;
  shadowCam.updateProjectionMatrix();
  key.position.set(span * 0.6, span * 1.5, span * 1.1);
  key.target.position.set(0, 0, 0);
  scene.add(key.target);
}

/* ------------------------------------------------------------------ 视图 */
const VIEWS = {
  front: [0.02, 0.05, 1],
  side: [1, 0.02, 0.03],
  top: [0.001, 1, 0.02],
  iso: [0.62, 0.34, 1],
};

let currentView = 'iso';
let userMoved = false;
let lastFrame = null;                 // 上一次自动取景的相机位置，用来判断用户是否真的动过视角
controls.addEventListener('end', () => {
  if (!lastFrame) return;
  const moved = camera.position.distanceTo(lastFrame.pos) > 0.5 || controls.target.distanceTo(lastFrame.tgt) > 0.5;
  if (moved) userMoved = true;        // 单纯点击选零件不算，拖动/缩放/平移才算
});

/* 按每个零件真实包围盒（含爆炸位移）算相机距离，比整体大盒子贴合得多 */
function fitDistance(dir) {
  const tan = Math.tan((camera.fov * Math.PI) / 180 / 2);
  const aspect = Math.max(camera.aspect, 0.35);
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir);
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();
  const t = Math.min(1, Math.max(0, S.explode / 100));
  const c = new THREE.Vector3();
  let dist = 0;
  S.parts.forEach((p) => {
    if (S.hidden.has(p.id)) return;
    const [x0, y0, z0, x1, y1, z1] = p.bbox;
    const ox = p.explode[0] * t, oy = p.explode[1] * t, oz = p.explode[2] * t;
    for (const x of [x0, x1]) {
      for (const y of [y0, y1]) {
        for (const z of [z0, z1]) {
          c.set(x + ox, y + oy, z + oz);
          const need = c.dot(dir) + Math.max(Math.abs(c.dot(right)) / (tan * aspect), Math.abs(c.dot(up)) / tan);
          if (need > dist) dist = need;
        }
      }
    }
  });
  return dist || 1;
}

function frameView(name, instant = false, t = null) {
  currentView = name;
  userMoved = false;
  const dir = new THREE.Vector3(...(VIEWS[name] || VIEWS.iso)).normalize();
  const dist = fitDistance(dir) * 1.04;
  const target = new THREE.Vector3(0, 0, 0);
  camera.position.copy(dir.multiplyScalar(dist)).add(target);
  controls.target.copy(target);
  controls.update();
  lastFrame = { pos: camera.position.clone(), tgt: target.clone() };
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
}

document.querySelectorAll('[data-view]').forEach((btn) => {
  btn.addEventListener('click', () => frameView(btn.dataset.view));
});

/* ------------------------------------------------------------------ 交互 */
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let pointerDown = null;
let hoverRaf = 0;

function pick(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);
  const targets = S.parts.filter((p) => !S.hidden.has(p.id)).map((p) => p.mesh);
  const hit = raycaster.intersectObjects(targets, false)[0];
  return hit ? S.byId.get(hit.object.userData.partId) : null;
}

canvas.addEventListener('pointerdown', (e) => {
  pointerDown = { x: e.clientX, y: e.clientY, t: performance.now() };
});

canvas.addEventListener('pointerup', (e) => {
  if (!pointerDown) return;
  const moved = Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y);
  const quick = performance.now() - pointerDown.t < 650;
  pointerDown = null;
  if (moved > 7 || !quick) return;
  const part = pick(e.clientX, e.clientY);
  if (!part) {
    if (!e.shiftKey) clearSelection();
    return;
  }
  if (e.shiftKey || e.metaKey || e.ctrlKey) {
    if (S.selected.has(part.id)) S.selected.delete(part.id);
    else S.selected.add(part.id);
    refreshSelection();
  } else {
    S.selected.clear();
    S.selected.add(part.id);
    refreshSelection();
    syncListSelection();
  }
});

canvas.addEventListener('dblclick', (e) => {
  const part = pick(e.clientX, e.clientY);
  if (!part) return;
  S.selected.clear();
  S.selected.add(part.id);
  refreshSelection();
  isolate();
});

canvas.addEventListener('pointermove', (e) => {
  if (pointerDown) {
    tooltip.hidden = true;
    canvas.classList.remove('pointing');
    return;
  }
  cancelAnimationFrame(hoverRaf);
  hoverRaf = requestAnimationFrame(() => {
    const part = pick(e.clientX, e.clientY);
    setHover(part);
    if (part) {
      const rect = wrap.getBoundingClientRect();
      tooltip.hidden = false;
      tooltip.style.left = e.clientX - rect.left + 'px';
      tooltip.style.top = e.clientY - rect.top + 'px';
      tooltip.innerHTML = `${part.name}<small>零件 ${String(part.id).padStart(2, '0')} · ${part.file}</small>`;
      canvas.classList.add('pointing');
    } else {
      tooltip.hidden = true;
      canvas.classList.remove('pointing');
    }
  });
});

canvas.addEventListener('pointerleave', () => {
  tooltip.hidden = true;
  canvas.classList.remove('pointing');
  setHover(null);
});

function setHover(part) {
  if (S.hovered === part) return;
  if (S.hovered) {
    const m = S.hovered.mesh.material;
    if (!S.selected.has(S.hovered.id)) m.emissive.setHex(0x000000);
    else m.emissive.setHex(0x2b1d05);
  }
  S.hovered = part;
  if (part && !S.selected.has(part.id)) {
    part.mesh.material.emissive.setHex(0x1a1508);
  }
  if (part) highlightRow(part.id, true);
  else document.querySelectorAll('.row.hot').forEach((r) => r.classList.remove('hot'));
}

/* ------------------------------------------------------------------ 选择 */
function clearSelection() {
  S.selected.clear();
  refreshSelection();
  syncListSelection();
}

function refreshSelection() {
  S.parts.forEach((p) => {
    const on = S.selected.has(p.id);
    p.mesh.material.emissive.setHex(on ? 0x2b1d05 : 0x000000);
    if (on && S.selected.size <= 12) {
      ensureOutline(p);
      p.outline.visible = true;
      p.outline.scale.setScalar(1.055);
    } else if (p.outline) {
      p.outline.visible = false;
    }
  });

  const n = S.selected.size;
  $('#selCount').textContent = n === 0 ? '未选择' : n === 1 ? '1 件' : `${n} 件`;
  const ids = [...S.selected];
  if (n === 0) {
    $('#selName').textContent = '点击模型中的零件';
    $('#selFile').textContent = 'Shift 点击可多选 · 双击可隔离';
    $('#selChip').style.background = 'transparent';
  } else if (n === 1) {
    const p = S.byId.get(ids[0]);
    $('#selName').textContent = `${String(p.id).padStart(2, '0')} · ${p.name}`;
    $('#selFile').textContent = p.file;
    $('#selChip').style.background = S.colors[p.id];
  } else {
    const uniq = new Set(ids.map((id) => S.colors[id]));
    $('#selName').textContent = `已选中 ${n} 个零件`;
    $('#selFile').textContent = uniq.size === 1 ? `统一颜色 ${[...uniq][0].toUpperCase()}` : '多种颜色';
    $('#selChip').style.background = uniq.size === 1 ? [...uniq][0] : 'linear-gradient(135deg,#f0c1d7,#a5c8e1)';
  }
  $('#btnHide').disabled = n === 0;
  $('#btnIsolate').disabled = n === 0;
  const sameGroup = currentColorGroup();
  const sameBtn = $('#btnSameColor');
  if (sameBtn) {
    sameBtn.disabled = !sameGroup;
    sameBtn.title = sameGroup
      ? `选中全部「${colorLabel(sameGroup.hex)}」共 ${sameGroup.ids.length} 件`
      : '当前选择不是单一颜色，或同色零件已经全选';
  }
  updateStats();
}

function ensureOutline(part) {
  if (part.outline) return;
  const [minX, minY, minZ, maxX, maxY, maxZ] = part.bbox;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const geo = part.geo.clone();
  geo.translate(-cx, -cy, -cz);
  const outline = new THREE.Mesh(geo, outlineMat);
  outline.position.set(cx, cy, cz);
  outline.scale.setScalar(1.055);
  outline.visible = false;
  outline.raycast = () => {};
  part.mesh.add(outline);
  part.outline = outline;
}

/* ------------------------------------------------------------------ 上色 */
function applyColor(hex, { silent = false, undoable = true } = {}) {
  if (!S.selected.size) {
    toast('先在模型或清单里选零件，再点色卡');
    return;
  }
  if (undoable) pushUndo();
  hex = hex.toLowerCase();
  S.selected.forEach((id) => {
    const p = S.byId.get(id);
    S.colors[id] = hex;
    p.material.color.set(hex);
    if (METALLIC.has(hex)) { p.material.metalness = 0.72; p.material.roughness = 0.32; }
    else { p.material.metalness = 0.04; p.material.roughness = 0.62; }
    const row = S.rows.get(id);
    if (row) row.chip.style.background = hex;
  });
  refreshSelection();
  commitActivePreset();          // 手动改色即实时写回当前方案
  updatePresetState();
  persist();
  if (!silent) toast(`已给 ${S.selected.size} 个零件上色 ${hex.toUpperCase()}`);
}

$('#palette').addEventListener('click', (e) => {
  const sw = e.target.closest('.swatch');
  if (!sw) return;
  applyColor(sw.dataset.hex);
  setActiveSwatch(sw.dataset.hex);
});

$('#customColor').addEventListener('pointerdown', () => {
  if (!S.colorUndoPending) { pushUndo(); S.colorUndoPending = true; }
});
$('#customColor').addEventListener('input', (e) => {
  $('#hexInput').value = e.target.value.toUpperCase();
  applyColor(e.target.value, { silent: true, undoable: false });
  setActiveSwatch(e.target.value.toLowerCase());
});
$('#customColor').addEventListener('change', () => { S.colorUndoPending = false; persist(); });
$('#applyHex').addEventListener('click', () => {
  let v = $('#hexInput').value.trim();
  if (!v.startsWith('#')) v = '#' + v;
  if (/^#[0-9a-f]{6}$/i.test(v)) { applyColor(v); $('#customColor').value = v; setActiveSwatch(v.toLowerCase()); }
  else toast('色值格式应为 #RRGGBB');
});

function setActiveSwatch(hex) {
  document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s.dataset.hex === hex));
}

/* ------------------------------------------------------------------ 方案 */
const presetSaveIcon = `<svg viewBox="0 0 24 24"><path d="M12 5v9"/><path d="M8 11l4 4 4-4"/><path d="M5 19h14"/></svg>`;
const presetDelIcon = `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>`;

function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

function loadCustomPresets() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(presetsKey()) || 'null'); } catch (e) { saved = null; }
  if (!saved || !Array.isArray(saved.presets)) return;
  saved.presets.slice(0, MAX_CUSTOM_PRESETS).forEach((p) => {
    if (!p || !p.name || !p.colors) return;
    presets.push({
      id: p.id || uid('u'),
      name: String(p.name).slice(0, 12),
      colors: p.colors,
      builtin: false,
    });
  });
}

function persistCustomPresets() {
  try {
    localStorage.setItem(presetsKey(), JSON.stringify({
      presets: presets.filter((p) => !p.builtin).map((p) => ({ id: p.id, name: p.name, colors: p.colors })),
    }));
  } catch (e) { /* 隐私模式忽略 */ }
}

function swatchDots(colors) {
  // 按零件表面积加权：大面积外壳的颜色排前面，避免「很多小螺丝」把主色挤掉
  const weight = new Map();
  S.parts.forEach((p) => {
    const c = (colors[String(p.id)] || colors[p.id] || '').toLowerCase();
    if (!c) return;
    weight.set(c, (weight.get(c) || 0) + (p.area || 1));
  });
  return [...weight.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([c]) => `<i style="background:${c}"></i>`).join('');
}

/* 方案被实时编辑后，只刷新它自己的色块，不整排重建 */
function refreshPresetDots(preset) {
  const card = [...document.querySelectorAll('.preset')].find((el) => el.dataset.preset === preset.id);
  const dots = card && card.querySelector('.dots');
  if (dots) dots.innerHTML = swatchDots(preset.colors);
}

function buildPresets({ scrollToEnd = false } = {}) {
  const box = $('#presetList');
  const prevScroll = box.scrollLeft;
  box.innerHTML = '';
  presets.forEach((preset) => {
    const el = document.createElement('div');
    el.className = 'preset';
    el.dataset.preset = preset.id;
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.title = `${preset.name}（${preset.builtin ? '内置' : '自定义'}）· 点击套用，悬停可保存 / 删除`;
    el.innerHTML = `<b>${escapeXml(preset.name)}</b>
      <span class="preset-foot">
        <span class="dots">${swatchDots(preset.colors)}</span>
        <span class="p-acts">
          <i data-act="save" title="把当前配色存进这个方案">${presetSaveIcon}</i>
          ${preset.builtin ? '' : `<i data-act="del" title="删除这个方案">${presetDelIcon}</i>`}
        </span>
      </span>`;
    el.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (act) {
        e.stopPropagation();
        if (act.dataset.act === 'save') overwritePreset(preset.id);
        else deletePreset(preset.id);
        return;
      }
      applyPreset(preset.id);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); applyPreset(preset.id); }
    });
    box.appendChild(el);
  });
  box.classList.toggle('scrollable', box.scrollWidth > box.clientWidth + 2);
  box.scrollLeft = scrollToEnd ? box.scrollWidth : prevScroll;
  updatePresetState();
}

function applyColors(colors, name, presetId = null) {
  commitActivePreset();          // 先把上一个方案的最后状态存下来，再切换
  pushUndo();
  S.parts.forEach((p) => {
    const hex = (colors[String(p.id)] || S.colors[p.id]).toLowerCase();
    S.colors[p.id] = hex;
    p.material.color.set(hex);
    p.material.metalness = METALLIC.has(hex) ? 0.72 : 0.04;
    p.material.roughness = METALLIC.has(hex) ? 0.32 : 0.62;
    const row = S.rows.get(p.id);
    if (row) row.chip.style.background = hex;
  });
  refreshSelection();
  updatePresetState(presetId);
  persist();
  toast(`已套用「${name}」`);
}

function applyPreset(id) {
  const preset = presets.find((p) => p.id === id) || defaultPresets.find((p) => p.id === id);
  if (!preset) return;
  applyColors(preset.colors, preset.name, preset.id);
}

/* 把当前配色实时写回正在使用的方案（内置方案只在本会话有效） */
function commitActivePreset() {
  if (S.presetId == null) return;
  const preset = presets.find((p) => p.id === S.presetId);
  if (!preset) return;
  const changed = S.parts.some((p) =>
    (preset.colors[String(p.id)] || '').toLowerCase() !== S.colors[p.id]);
  if (!changed) return;
  preset.colors = { ...S.colors };
  if (!preset.builtin) persistCustomPresets();
  refreshPresetDots(preset);
}

/* 把当前配色覆盖进某个方案（内置方案的改动只在本次会话有效） */
function overwritePreset(id) {
  const preset = presets.find((p) => p.id === id);
  if (!preset) return;
  preset.colors = { ...S.colors };
  S.presetId = preset.id;
  if (!preset.builtin) persistCustomPresets();
  buildPresets();
  toast(preset.builtin
    ? `「${preset.name}」已更新（内置方案仅本次有效，重进恢复默认）`
    : `「${preset.name}」已更新为当前配色`);
}

function deletePreset(id) {
  const preset = presets.find((p) => p.id === id);
  if (!preset) return;
  if (preset.builtin) { toast('内置方案不能删除，用「重置」恢复默认'); return; }
  presets = presets.filter((p) => p.id !== id);
  if (S.presetId === id) S.presetId = null;
  persistCustomPresets();
  buildPresets();
  toast(`已删除方案「${preset.name}」`);
}

function saveAsNewPreset() {
  const custom = presets.filter((p) => !p.builtin).length;
  if (custom >= MAX_CUSTOM_PRESETS) {
    toast(`自定义方案最多 ${MAX_CUSTOM_PRESETS} 个，先删掉一个再存`);
    return;
  }
  const input = $('#newPresetName');
  const base = (input.value || '').trim().slice(0, 12) || `方案 ${custom + 1}`;
  let name = base, n = 2;
  while (presets.some((p) => p.name === name)) name = `${base} ${n++}`;
  const preset = { id: uid('u'), name, colors: { ...S.colors }, builtin: false };
  presets.push(preset);
  S.presetId = preset.id;        // 新方案直接处于选中态（即使配色与某套内置方案相同）
  input.value = '';
  closePresetBar();
  persistCustomPresets();
  buildPresets({ scrollToEnd: true });
  toast(`已存为新方案「${name}」`);
}

function openPresetBar() {
  const custom = presets.filter((p) => !p.builtin).length;
  if (custom >= MAX_CUSTOM_PRESETS) {
    toast(`自定义方案最多 ${MAX_CUSTOM_PRESETS} 个，先删掉一个再存`);
    return;
  }
  $('#presetBar').hidden = false;
  const input = $('#newPresetName');
  input.placeholder = `方案 ${custom + 1}（可改）`;
  input.focus();
}

function closePresetBar() {
  $('#presetBar').hidden = true;
  $('#newPresetName').value = '';
}

async function resetPresets() {
  const ok = await askConfirm({
    title: '重置配色方案',
    message: '将会丢弃所有新增方案。默认的方案会还原。',
    ok: '确认',
  });
  if (!ok) return;
  presets = defaultPresets.map((p) => ({ ...p, colors: { ...p.colors }, builtin: true }));
  S.presetId = null;
  persistCustomPresets();            // 自定义方案一并清掉
  buildPresets();
  toast('已恢复四套默认方案，新增方案已清除');
}

function updatePresetState(preferredId = null) {
  const matches = (preset) => S.parts.every((p) =>
    (preset.colors[String(p.id)] || '').toLowerCase() === S.colors[p.id]);

  let cur = null;
  if (preferredId) {
    const p = presets.find((x) => x.id === preferredId);
    if (p && matches(p)) cur = p;
  }
  if (!cur && S.presetId) {
    const p = presets.find((x) => x.id === S.presetId);
    if (p && matches(p)) cur = p;
  }
  if (!cur) cur = presets.find(matches) || null;

  S.presetId = cur ? cur.id : null;
  document.querySelectorAll('.preset').forEach((el) => el.classList.toggle('active', !!cur && el.dataset.preset === cur.id));
  const custom = presets.filter((p) => !p.builtin).length;
  if ($('#presetCount')) {
    $('#presetCount').textContent = `${custom}/${MAX_CUSTOM_PRESETS}`;
    $('#presetCount').classList.toggle('full', custom >= MAX_CUSTOM_PRESETS);
  }
}

$('#savePreset').addEventListener('click', openPresetBar);
$('#savePresetConfirm').addEventListener('click', saveAsNewPreset);
$('#savePresetCancel').addEventListener('click', closePresetBar);
$('#newPresetName').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveAsNewPreset(); }
  else if (e.key === 'Escape') { e.preventDefault(); closePresetBar(); }
});
$('#resetPresets').addEventListener('click', resetPresets);

/* ------------------------------------------------------------------ 确认弹窗 */
let confirmResolve = null;
function askConfirm({ title, message, ok = '确认' }) {
  return new Promise((resolve) => {
    confirmResolve = resolve;
    $('#confirmTitle').textContent = title;
    $('#confirmText').textContent = message;
    $('#confirmOk').textContent = ok;
    const modal = $('#confirmModal');
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add('show'));
  });
}
function closeConfirm(result) {
  const modal = $('#confirmModal');
  if (!modal.classList.contains('show') && modal.hidden) return;
  modal.classList.remove('show');
  setTimeout(() => { if (!modal.classList.contains('show')) modal.hidden = true; }, 190);
  const done = confirmResolve;
  confirmResolve = null;
  if (done) done(result);
}
$('#confirmOk').addEventListener('click', () => closeConfirm(true));
$('#confirmCancel').addEventListener('click', () => closeConfirm(false));
$('#confirmModal').addEventListener('click', (e) => {
  if (e.target.id === 'confirmModal') closeConfirm(false);
});

/* ------------------------------------------------------------------ 面板分区 */
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => {
      const on = t === tab;
      t.classList.toggle('active', on);
      t.setAttribute('aria-selected', String(on));
    });
    document.querySelectorAll('.pane').forEach((pane) =>
      pane.classList.toggle('active', pane.id === 'pane-' + tab.dataset.tab));
  });
});

/* ------------------------------------------------------------------ 色卡 */
function buildPalette() {
  const box = $('#palette');
  box.innerHTML = palette.map((c) =>
    `<button class="swatch" data-hex="${c.hex.toLowerCase()}" data-name="${c.name}" style="background:${c.hex}" aria-label="${c.name}"></button>`
  ).join('');
}

/* ------------------------------------------------------------------ 零件清单 */
const eyeOn = `<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="2.6"/></svg>`;
const eyeOff = `<svg viewBox="0 0 24 24"><path d="M3 3l18 18"/><path d="M10.6 6.2A10.9 10.9 0 0 1 12 6c6.4 0 10 6 10 6a18 18 0 0 1-3.1 3.7"/><path d="M6.1 8.1A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 4-.8"/></svg>`;
const dlIcon = `<svg viewBox="0 0 24 24"><path d="M12 4v10"/><path d="M8 11l4 4 4-4"/><path d="M5 19h14"/></svg>`;

function buildList() {
  const box = $('#partList');
  box.innerHTML = '';
  S.parts.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'row';
    row.dataset.id = p.id;
    row.innerHTML = `
      <span class="idx">${String(p.id).padStart(2, '0')}</span>
      <i class="chip" style="background:${S.colors[p.id]}"></i>
      <span class="nm">${p.name}<small>${p.file}</small></span>
      <button class="icon eye" title="隐藏 / 显示">${eyeOn}</button>
      <button class="icon dl" title="下载该零件 3MF">${dlIcon}</button>`;
    row.addEventListener('click', (e) => {
      if (e.target.closest('.eye') || e.target.closest('.dl')) return;
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        if (S.selected.has(p.id)) S.selected.delete(p.id);
        else S.selected.add(p.id);
      } else {
        S.selected.clear();
        S.selected.add(p.id);
      }
      refreshSelection();
      syncListSelection();
    });
    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('.eye') || e.target.closest('.dl')) return;
      S.selected = new Set([p.id]);
      refreshSelection();
      syncListSelection();
      isolate();          // 和双击模型一致：只留这一个零件
    });
    row.addEventListener('mouseenter', () => setHover(p));
    row.addEventListener('mouseleave', () => setHover(null));
    row.querySelector('.eye').addEventListener('click', (e) => { e.stopPropagation(); toggleHidden(p.id); });
    row.querySelector('.dl').addEventListener('click', (e) => { e.stopPropagation(); downloadPartAction(p); });
    // 点色块 = 按这个颜色筛选清单
    const chip = row.querySelector('.chip');
    chip.title = '按这个颜色筛选';
    chip.addEventListener('click', (e) => {
      e.stopPropagation();
      S.colorFilter = S.colorFilter === S.colors[p.id] ? null : S.colors[p.id];
      buildColorFilter();
      applyListFilter();
    });
    const meta = {
      el: row,
      chip,
      eye: row.querySelector('.eye'),
    };
    S.rows.set(p.id, meta);
    box.appendChild(row);
  });
  updateStats();
}

function highlightRow(id, hot) {
  const r = S.rows.get(id);
  document.querySelectorAll('.row.hot').forEach((x) => x.classList.remove('hot'));
  if (r && hot) r.el.classList.add('hot');
}

function syncListSelection() {
  S.rows.forEach((r, id) => r.el.classList.toggle('active', S.selected.has(id)));
}

function updateStats() {
  syncListRows();
  const changed = S.parts.filter((p) => S.colors[p.id] !== p.baseline).length;
  const visible = S.parts.filter((p) => !S.hidden.has(p.id));
  const colorCount = new Set(visible.map((p) => S.colors[p.id].toUpperCase())).size;
  const shown = S.shownCount == null ? S.parts.length : S.shownCount;
  const filtering = !!S.colorFilter || !!($('#searchInput').value || '').trim();
  $('#partStat').textContent = filtering
    ? `筛选 ${shown} / ${S.parts.length} 件`
    : `${visible.length} / ${S.parts.length} 件${changed ? ` · 已改 ${changed}` : ''}`;
  $('#statusPill').innerHTML = `<b>${visible.length}</b> 件 · ${colorCount} 色`;
  if ($('#tabCount')) $('#tabCount').textContent = String(visible.length);
  buildColorFilter();
  buildCurrentColors();
  if (!$('#splitBtn').classList.contains('busy')) {
    $('#splitHint').textContent = `${colorCount} 色 · 每色一个 3MF · 打包 ZIP`;
  }
}

/* 当前配色前四（按可见零件表面积加权） */
function buildCurrentColors() {
  const box = $('#currentColors');
  if (!box) return;
  const weight = new Map();
  let total = 0;
  S.parts.forEach((p) => {
    if (S.hidden.has(p.id)) return;
    const c = S.colors[p.id];
    const a = p.area || 1;
    weight.set(c, (weight.get(c) || 0) + a);
    total += a;
  });
  const top = [...weight.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  box.innerHTML = top.map(([hex, a]) => {
    const pct = total ? Math.round((a / total) * 100) : 0;
    return `<span class="cc" title="${colorLabel(hex)} · ${pct}%">
      <i style="background:${hex}"></i><b>${colorLabel(hex)}</b><em>${pct}%</em></span>`;
  }).join('');
}

/* 按颜色筛选零件清单 */
function colorCounts() {
  const map = new Map();
  S.parts.forEach((p) => map.set(S.colors[p.id], (map.get(S.colors[p.id]) || 0) + 1));
  return [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function buildColorFilter() {
  const box = $('#colorFilter');
  if (!box) return;
  const counts = colorCounts();
  if (S.colorFilter && !counts.some(([hex]) => hex === S.colorFilter)) S.colorFilter = null;
  box.innerHTML = `<button class="cfilter all${S.colorFilter ? '' : ' active'}" data-hex="">全部 ${S.parts.length}</button>`
    + counts.map(([hex, n]) => `<button class="cfilter${S.colorFilter === hex ? ' active' : ''}" data-hex="${hex}"
        title="${colorLabel(hex)} · ${n} 件"><i style="background:${hex}"></i>${n}</button>`).join('');
}

function syncListRows() {
  const q = ($('#searchInput').value || '').trim().toLowerCase();
  let shown = 0;
  S.rows.forEach((r, id) => {
    const p = S.byId.get(id);
    const hitSearch = !q || p.name.toLowerCase().includes(q) || p.file.toLowerCase().includes(q) || String(p.id) === q;
    const hitColor = !S.colorFilter || S.colors[id] === S.colorFilter;
    const on = hitSearch && hitColor;
    r.el.style.display = on ? '' : 'none';
    if (on) shown++;
  });
  S.shownCount = shown;
}

function applyListFilter() {
  updateStats();
}

/* 当前选择若为单一颜色，取出该颜色的全部可见零件 */
function currentColorGroup() {
  const ids = [...S.selected];
  if (!ids.length) return null;
  const hex = S.colors[ids[0]];
  if (ids.some((id) => S.colors[id] !== hex)) return null;
  const group = S.parts.filter((p) => !S.hidden.has(p.id) && S.colors[p.id] === hex);
  if (group.length <= ids.length) return null;
  return { hex, ids: group.map((p) => p.id) };
}

function selectSameColor() {
  const group = currentColorGroup();
  if (!group) { toast('当前选择不是单一颜色，或同色零件已经全选'); return; }
  S.selected = new Set(group.ids);
  refreshSelection();
  syncListSelection();
  const row = S.rows.get(group.ids[0]);
  if (row) row.el.scrollIntoView({ block: 'nearest' });
  toast(`已选中「${colorLabel(group.hex)}」共 ${group.ids.length} 件`);
}

$('#btnSameColor').addEventListener('click', selectSameColor);

$('#colorFilter').addEventListener('click', (e) => {
  const chip = e.target.closest('.cfilter');
  if (!chip) return;
  S.colorFilter = chip.dataset.hex || null;
  buildColorFilter();
  applyListFilter();
});

function toggleHidden(id) {
  pushUndo();
  if (S.hidden.has(id)) S.hidden.delete(id); else S.hidden.add(id);
  syncVisibility();
  persist();
}

function syncVisibility() {
  S.parts.forEach((p) => {
    const hidden = S.hidden.has(p.id);
    p.mesh.visible = !hidden;
    if (p.outline) p.outline.visible = !hidden && S.selected.has(p.id);
    const r = S.rows.get(p.id);
    if (r) {
      r.el.classList.toggle('hidden', hidden);
      r.eye.classList.toggle('off', hidden);
      r.eye.innerHTML = hidden ? eyeOff : eyeOn;
    }
  });
  if (S.hovered && S.hidden.has(S.hovered.id)) { S.hovered = null; tooltip.hidden = true; }
  syncDisplay();
  updateStats();
}

/* 外露银管：不参与配色、不计入零件数，只在「完整装配」时出现 */
function syncDisplay() {
  const show = S.explodeTarget === 0 && S.explode < 8 && S.hidden.size === 0;
  S.display.forEach((m) => { m.visible = show; });
}

function hideSelected() {
  if (!S.selected.size) return;
  pushUndo();
  S.selected.forEach((id) => S.hidden.add(id));
  S.selected.clear();
  syncVisibility();
  refreshSelection();
  syncListSelection();
  persist();
  toast('已隐藏所选零件');
}

function isolate() {
  if (!S.selected.size) return;
  pushUndo();
  S.parts.forEach((p) => { if (!S.selected.has(p.id)) S.hidden.add(p.id); else S.hidden.delete(p.id); });
  syncVisibility();
  persist();
  toast('已隔离所选零件');
}

function showAll() {
  if (!S.hidden.size) { toast('所有零件都可见'); return; }
  pushUndo();
  S.hidden.clear();
  syncVisibility();
  persist();
  toast('已显示全部零件');
}

$('#btnHide').addEventListener('click', hideSelected);
$('#btnIsolate').addEventListener('click', isolate);
$('#btnShowAll').addEventListener('click', showAll);
$('#showAllBtn').addEventListener('click', showAll);

$('#btnSelectAll').addEventListener('click', () => {
  const pool = S.parts.filter((p) => !S.hidden.has(p.id) && (!S.colorFilter || S.colors[p.id] === S.colorFilter));
  S.selected = new Set(pool.map((p) => p.id));
  refreshSelection();
  syncListSelection();
  if (S.colorFilter) toast(`已选中当前筛选的 ${pool.length} 件`);
});

/* 搜索 + 颜色筛选 */
$('#searchInput').addEventListener('input', applyListFilter);

/* 聚焦 */
function focusPart(part) {
  const c = new THREE.Vector3(...part.centroid);
  const targetDist = Math.max(180, Math.max(...part.bbox.slice(3).map((v, i) => v - part.bbox[i])) * 2.6);
  const dir = new THREE.Vector3().subVectors(camera.position, controls.target).normalize();
  controls.target.copy(c);
  camera.position.copy(c).add(dir.multiplyScalar(targetDist));
}

/* ------------------------------------------------------------------ 爆炸 */
function setExplode(v) {
  S.explodeTarget = v;
  const r = $('#explodeRange');
  r.value = v;
  r.style.setProperty('--fill', v + '%');
  $('#explodeLabel').textContent = v === 0 ? '组装状态' : v >= 99 ? '完全爆炸' : `爆炸 ${v}%`;
  $('#explodeBtn').classList.toggle('active', v > 0);
  syncDisplay();                                   // 展示银管只在完整装配状态出现
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.remove('active'));
  if (!userMoved) frameView(currentView, true);   // 爆炸时自动退让，保证整机仍在画面里
}

$('#explodeRange').addEventListener('input', (e) => setExplode(Number(e.target.value)));
$('#explodeBtn').addEventListener('click', () => setExplode(S.explodeTarget > 0 ? 0 : 100));

/* ------------------------------------------------------------------ 撤销 */
function snapshot() {
  return {
    colors: { ...S.colors },
    hidden: [...S.hidden],
    presetId: S.presetId,
  };
}
function pushUndo() {
  S.undo.push(snapshot());
  if (S.undo.length > 60) S.undo.shift();
  S.redo.length = 0;
}
function applySnapshot(s) {
  S.colors = { ...s.colors };
  S.hidden = new Set(s.hidden);
  S.presetId = s.presetId;
  S.parts.forEach((p) => {
    const hex = S.colors[p.id];
    p.material.color.set(hex);
    p.material.metalness = METALLIC.has(hex) ? 0.72 : 0.04;
    p.material.roughness = METALLIC.has(hex) ? 0.32 : 0.62;
    const r = S.rows.get(p.id);
    if (r) r.chip.style.background = hex;
  });
  syncVisibility();
  refreshSelection();
  updatePresetState();
  persist();
}
function undo() {
  if (!S.undo.length) return;
  S.redo.push(snapshot());
  applySnapshot(S.undo.pop());
  toast('已撤销');
}
function redo() {
  if (!S.redo.length) return;
  S.undo.push(snapshot());
  applySnapshot(S.redo.pop());
  toast('已重做');
}
$('#undoBtn').addEventListener('click', undo);

/* ------------------------------------------------------------------ 持久化 */
function persist() {
  try {
    localStorage.setItem(designKey(), JSON.stringify({
      colors: S.colors, hidden: [...S.hidden], presetId: S.presetId,
    }));
  } catch (e) { /* 隐私模式下忽略 */ }
}
function loadSaved() {
  try {
    const raw = localStorage.getItem(designKey());
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function restoreDesign(saved) {
  if (saved && saved.hidden) {
    saved.hidden.forEach((id) => { if (S.byId.has(Number(id))) S.hidden.add(Number(id)); });
    syncVisibility();
  }
  updatePresetState();
  refreshSelection();
  setExplode(0);
}

$('#resetAll').addEventListener('click', () => {
  pushUndo();
  S.hidden.clear();
  S.selected.clear();
  applyColors(defaultPresets[0].colors, defaultPresets[0].name, defaultPresets[0].id);
  S.selected.clear();
  refreshSelection();
  syncListSelection();
  syncVisibility();
  setExplode(0);
  frameView('iso');
  toast('已恢复默认');
});

/* ------------------------------------------------------------------ 3MF 导出 */
async function loadSourceZip() {
  if (S.sourceZip) return S.sourceZip;
  toast('正在读取原始 3MF 工程…');
  const buf = await (await fetch('./' + modelMeta.source3mf)).arrayBuffer();
  S.sourceZipBytes = new Uint8Array(buf);
  S.sourceZip = unzipSync(S.sourceZipBytes);
  return S.sourceZip;
}

const dec = (u8) => new TextDecoder('utf-8').decode(u8);
const enc = (str) => new TextEncoder().encode(str);

function colorSlots() {
  // 只统计可见零件的颜色，隐藏件不占耗材槽
  const visible = S.parts.filter((p) => !S.hidden.has(p.id));
  const pool = visible.length ? visible : S.parts;
  const freq = new Map();
  pool.forEach((p) => {
    const c = S.colors[p.id].toUpperCase();
    freq.set(c, (freq.get(c) || 0) + 1);
  });
  const all = [...freq.keys()];
  const order = all.slice().sort((a, b) => freq.get(b) - freq.get(a));
  const remap = new Map(all.map((c) => [c, c]));
  const nearest = (c) => {
    let best = order[0], bestD = Infinity;
    order.forEach((k) => {
      const d = colorDist(c, k);
      if (d < bestD) { bestD = d; best = k; }
    });
    return best;
  };
  let merged = false;
  if (order.length > 16) {                     // Bambu 工程最多 16 个耗材槽
    order.length = 16;
    merged = true;
    all.forEach((c) => {
      if (!order.includes(c)) remap.set(c, nearest(c));
    });
  }
  const slotOf = new Map();
  S.parts.forEach((p) => {
    const raw = S.colors[p.id].toUpperCase();
    const c = remap.get(raw) || nearest(raw);
    slotOf.set(p.id, order.indexOf(c) + 1);
  });
  return { order, slotOf, merged };
}

function colorDist(a, b) {
  const pa = parseInt(a.slice(1), 16), pb = parseInt(b.slice(1), 16);
  const dr = ((pa >> 16) & 255) - ((pb >> 16) & 255);
  const dg = ((pa >> 8) & 255) - ((pb >> 8) & 255);
  const db = (pa & 255) - (pb & 255);
  return dr * dr + dg * dg + db * db;
}

/* 只替换少数条目、其余原始压缩块直接搬移，导出几乎与读取一样快 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(u8) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function rewriteZip(source, replacements, drop) {
  const dv = new DataView(source.buffer, source.byteOffset, source.byteLength);
  let eocd = -1;
  for (let i = source.length - 22; i >= Math.max(0, source.length - 66000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('3MF 不是有效的 ZIP');
  const total = dv.getUint16(eocd + 10, true);
  const cdOff = dv.getUint32(eocd + 16, true);

  const entries = [];
  let p = cdOff;
  for (let i = 0; i < total; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('3MF 中央目录损坏');
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const name = new TextDecoder().decode(source.subarray(p + 46, p + 46 + nlen));
    entries.push({
      name,
      raw: source.slice(p, p + 46 + nlen + elen + clen),
      nlen, elen, clen,
      flags: dv.getUint16(p + 8, true),
      csize: dv.getUint32(p + 20, true),
      lho: dv.getUint32(p + 42, true),
    });
    p += 46 + nlen + elen + clen;
  }

  const chunks = [];
  const central = [];
  let offset = 0;

  entries.forEach((e) => {
    if (drop && drop.has(e.name)) return;      // 拆分导出：整块丢掉不需要的几何文件
    const data = replacements[e.name];
    let local;
    if (data) {
      const crc = crc32(data);
      const nameBytes = new TextEncoder().encode(e.name);
      local = new Uint8Array(30 + nameBytes.length + data.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0, true);
      lv.setUint16(8, 0, true);            // store: 不再压缩
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      local.set(data, 30 + nameBytes.length);

      // 中央目录条目：去掉 extra 字段，写入新的大小
      const head = e.raw.subarray(0, 46 + e.nlen);
      const tail = e.raw.subarray(46 + e.nlen + e.elen);
      const cen = new Uint8Array(head.length + tail.length);
      cen.set(head, 0);
      cen.set(tail, head.length);
      const cv = new DataView(cen.buffer);
      cv.setUint16(8, 0, true);
      cv.setUint16(10, 0, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint32(42, offset, true);
      central.push(cen);
    } else {
      const nlen = dv.getUint16(e.lho + 26, true);
      const elen = dv.getUint16(e.lho + 28, true);
      local = source.subarray(e.lho, e.lho + 30 + nlen + elen + e.csize);
      const cen = e.raw.slice(0);
      new DataView(cen.buffer).setUint32(42, offset, true);
      central.push(cen);
    }
    chunks.push(local);
    offset += local.length;
  });

  const cdBytes = new Uint8Array(central.reduce((s, c) => s + c.length, 0));
  let cp = 0;
  central.forEach((c) => { cdBytes.set(c, cp); cp += c.length; });

  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cdBytes.length, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdBytes.length + 22);
  let op = 0;
  chunks.forEach((c) => { out.set(c, op); op += c.length; });
  out.set(cdBytes, op);
  out.set(end, op + cdBytes.length);
  return out;
}

function xmlParse(bytes, label) {
  const doc = new DOMParser().parseFromString(dec(bytes), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error(label + ' 解析失败');
  return doc;
}
function kids(node, tag) {
  return Array.from(node.childNodes).filter((n) => n.nodeType === 1 && (!tag || n.tagName === tag));
}
function metaMap(node) {
  const out = new Map();
  kids(node, 'metadata').forEach((m) => out.set(m.getAttribute('key'), m));
  return out;
}

/* 通用：只保留 keepParts 这批零件，生成一份完整打印工程 3MF */
async function buildProject3MF({ keepParts, colors, slotByPart, dropUnusedGeometry = false, title = '' }) {
  const files = { ...(await loadSourceZip()) };
  const upper = colors.map((c) => c.toUpperCase());
  const n = upper.length;

  // 零件 → 对象 id / 槽位
  const slotByObj = new Map();
  const keepObj = new Set();
  keepParts.forEach((p) => {
    if (!p.objectId) return;
    const key = String(p.objectId);
    keepObj.add(key);
    slotByObj.set(key, slotByPart.get(p.id) || 1);
  });

  /* ---------- 1) model_settings.config：改槽位 + 删除不要的对象 ---------- */
  const cfgDoc = xmlParse(files['Metadata/model_settings.config'], 'model_settings.config');
  const cfgRoot = cfgDoc.documentElement;
  const removedNames = new Set();

  Array.from(cfgRoot.getElementsByTagName('object')).forEach((obj) => {
    const id = obj.getAttribute('id');
    const metas = metaMap(obj);
    if (!keepObj.has(id)) {
      const nm = metas.get('name');
      if (nm) removedNames.add(nm.getAttribute('value'));
      obj.remove();
      return;
    }
    const slot = slotByObj.get(id);
    if (!slot) return;
    const ex = metas.get('extruder');
    if (ex) ex.setAttribute('value', String(slot));
    else {
      const m = cfgDoc.createElement('metadata');
      m.setAttribute('key', 'extruder');
      m.setAttribute('value', String(slot));
      obj.insertBefore(m, obj.firstChild);
    }
  });

  // 盘内实例：删掉不要的，按剩余对象统计每盘用到的槽位
  const plateSlots = new Map();
  Array.from(cfgRoot.getElementsByTagName('plate')).forEach((plate) => {
    let pid = '';
    kids(plate, 'metadata').forEach((m) => {
      const k = m.getAttribute('key');
      if (k === 'plater_id') pid = m.getAttribute('value');
      else if (k === 'filament_maps') m.setAttribute('value', new Array(n).fill('1').join(' '));
      else if (k === 'filament_volume_maps') m.setAttribute('value', new Array(n).fill('0').join(' '));
    });
    const slots = new Set();
    Array.from(plate.getElementsByTagName('model_instance')).forEach((mi) => {
      const oid = (metaMap(mi).get('object_id') || { getAttribute: () => null }).getAttribute('value');
      if (!oid) return;
      if (!keepObj.has(oid)) { mi.remove(); return; }
      const s = slotByObj.get(oid);
      if (s) slots.add(s);
    });
    plateSlots.set(pid, [...slots].sort((a, b) => a - b));
  });

  Array.from(cfgRoot.getElementsByTagName('assemble_item')).forEach((it) => {
    if (!keepObj.has(it.getAttribute('object_id'))) it.remove();
  });

  files['Metadata/model_settings.config'] = enc(new XMLSerializer().serializeToString(cfgDoc));

  /* ---------- 2) 3dmodel.model：把不要的对象从 build 和资源里移除 ---------- */
  const mdlDoc = xmlParse(files['3D/3dmodel.model'], '3dmodel.model');
  const keptPaths = new Set();
  Array.from(mdlDoc.getElementsByTagName('object')).forEach((o) => {
    if (keepObj.has(o.getAttribute('id'))) {
      Array.from(o.getElementsByTagName('component')).forEach((c) => {
        const pth = c.getAttribute('p:path');
        if (pth) keptPaths.add(pth);
      });
    }
  });
  Array.from(mdlDoc.getElementsByTagName('item')).forEach((it) => {
    if (!keepObj.has(it.getAttribute('objectid'))) it.remove();
  });
  Array.from(mdlDoc.getElementsByTagName('object')).forEach((o) => {
    if (!keepObj.has(o.getAttribute('id'))) o.remove();
  });

  if (title) {
    const NS = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
    const metas = kids(mdlDoc.documentElement, 'metadata');
    const t = metas.find((m) => m.getAttribute('name') === 'Title');
    if (t) t.textContent = title;
    else {
      const m = mdlDoc.createElementNS(NS, 'metadata');
      m.setAttribute('name', 'Title');
      m.textContent = title;
      mdlDoc.documentElement.insertBefore(m, mdlDoc.getElementsByTagName('resources')[0]);
    }
  }
  files['3D/3dmodel.model'] = enc(new XMLSerializer().serializeToString(mdlDoc));

  // 拆分导出时把不需要的几何文件整块丢掉，并同步剪掉 rels 里的引用
  const drop = new Set();
  if (dropUnusedGeometry) {
    const keepFiles = new Set([...keptPaths].map((p) => p.replace(/^\//, '')));
    Object.keys(files).forEach((name) => {
      if (name.startsWith('3D/Objects/') && !keepFiles.has(name)) drop.add(name);
      // 盘缩略图是整机配色的旧图，拆分包里留着会显示其它颜色，干脆去掉让拓竹自己生成
      else if (/^Metadata\/(plate|plate_no_light|top|pick)_\d+(_small)?\.png$/.test(name)) drop.add(name);
    });
    const relsKey = '3D/_rels/3dmodel.model.rels';
    if (files[relsKey]) {
      const relDoc = xmlParse(files[relsKey], '3dmodel.model.rels');
      Array.from(relDoc.getElementsByTagName('Relationship')).forEach((r) => {
        const target = r.getAttribute('Target');
        if (target && target.startsWith('/3D/Objects/') && !keptPaths.has(target)) r.remove();
      });
      files[relsKey] = enc(new XMLSerializer().serializeToString(relDoc));
    }
  }

  /* ---------- 3) 耗材清单：颜色要写全所有相关字段 ---------- */
  const proj = JSON.parse(dec(files['Metadata/project_settings.config']));
  const origCount = Array.isArray(proj.filament_colour) ? proj.filament_colour.length : n;
  Object.keys(proj).forEach((k) => {
    const v = proj[k];
    // 只对齐「每耗材一项」的数组（长度是原耗材数的整数倍），喷嘴等其它数组保持原长度
    if (Array.isArray(v) && origCount > 0 && v.length && v.length % origCount === 0) {
      const per = v.slice(0, origCount);
      const out = [];
      for (let i = 0; i < n; i++) out.push(per[Math.min(i, per.length - 1)]);
      proj[k] = out;
    }
  });
  const fill = (x) => new Array(n).fill(x);
  proj.filament_colour = upper.slice();
  proj.filament_multi_colour = upper.slice();          // 拓竹实际渲染用的是这一份
  proj.filament_colour_type = fill('1');               // 1 = 单色，避免走渐变色逻辑
  proj.filament_is_mixed = fill('0');
  proj.default_filament_colour = fill('');
  proj.filament_mixed_gradient = fill('0');
  proj.filament_mixed_gradient_range = fill('');
  proj.filament_mixed_components = fill('');
  proj.filament_mixed_sublayer_ratios = fill('');
  proj.filament_self_index = upper.map((_, i) => String(i + 1));
  files['Metadata/project_settings.config'] = enc(JSON.stringify(proj));

  /* ---------- 4) 每个盘的耗材颜色表要跟着改 ---------- */
  const isRemoved = (name) => {
    if (removedNames.has(name)) return true;
    for (const n2 of removedNames) if (name.startsWith(n2 + '_(')) return true;
    return false;
  };
  plateSlots.forEach((slots, pid) => {
    const key = 'Metadata/plate_' + pid + '.json';
    if (!files[key]) return;
    const pd = JSON.parse(dec(files[key]));
    // 该盘没有剩余零件时退回整份工程的槽位，避免出现空颜色表
    const used = slots.length ? slots : upper.map((_, i) => i + 1);
    pd.filament_colors = used.map((s) => upper[s - 1]);
    pd.filament_ids = used;
    pd.first_extruder = used[0];
    if (Array.isArray(pd.bbox_objects)) {
      pd.bbox_objects = pd.bbox_objects.filter((b) => !isRemoved(b.name));
      if (pd.bbox_objects.length) {
        const b = pd.bbox_objects.map((o) => o.bbox);
        pd.bbox_all = [
          Math.min(...b.map((v) => v[0])), Math.min(...b.map((v) => v[1])),
          Math.max(...b.map((v) => v[2])), Math.max(...b.map((v) => v[3])),
        ];
      }
    }
    files[key] = enc(JSON.stringify(pd));
  });

  const replace = {
    'Metadata/model_settings.config': files['Metadata/model_settings.config'],
    'Metadata/project_settings.config': files['Metadata/project_settings.config'],
    '3D/3dmodel.model': files['3D/3dmodel.model'],
  };
  if (dropUnusedGeometry && files['3D/_rels/3dmodel.model.rels']) {
    replace['3D/_rels/3dmodel.model.rels'] = files['3D/_rels/3dmodel.model.rels'];
  }
  plateSlots.forEach((_, pid) => {
    const key = 'Metadata/plate_' + pid + '.json';
    if (files[key]) replace[key] = files[key];
  });

  return rewriteZip(S.sourceZipBytes, replace, drop);
}

/* 导出文件名前缀：跟着当前模型走 */
function modelTag() {
  return (modelMeta?.name || '配色').replace(/\s+/g, '-').replace(/[\\/:*?"<>|]/g, '');
}

async function buildExport3MF() {
  const { order, slotOf, merged } = colorSlots();
  const visible = S.parts.filter((p) => !S.hidden.has(p.id));
  const keep = visible.length ? visible : S.parts;
  const upper = order.map((c) => c.toUpperCase());
  const bytes = await buildProject3MF({ keepParts: keep, colors: upper, slotByPart: slotOf });
  return { bytes, colors: upper, merged, hidden: S.parts.length - keep.length };
}

async function export3MF() {
  const btn = $('#downloadBtn');
  btn.classList.add('busy');
  const label = btn.textContent;
  btn.textContent = '正在写入 3MF…';
  try {
    const { bytes, colors, merged, hidden } = await buildExport3MF();
    const stamp = new Date();
    const pad = (v) => String(v).padStart(2, '0');
    const name = `${modelTag()}-配色-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.3mf`;
    saveBlob(new Blob([bytes], { type: 'application/octet-stream' }), name);
    toast(`已导出 ${colors.length} 种颜色的 3MF（${(bytes.length / 1048576).toFixed(1)} MB）${hidden ? ` · 已剔除 ${hidden} 件隐藏零件` : ''}${merged ? ' · 超出 16 色的部分已并入最接近的颜色' : ''}`);
  } catch (err) {
    console.error(err);
    toast('导出失败：' + err.message);
  } finally {
    btn.classList.remove('busy');
    btn.textContent = label;
  }
}

/* ---------------- 按颜色拆分导出 ---------------- */
function colorLabel(hex) {
  const h = hex.toLowerCase();
  const hit = palette.find((c) => c.hex.toLowerCase() === h);
  return hit ? hit.name : `自定义-${h.slice(1).toUpperCase()}`;
}

function safeFileName(s) {
  return String(s).replace(/[\\/:*?"<>|#\s]+/g, '_');
}

/* 只做 store 的 ZIP（内部 3MF 已是压缩包，再压一次没收益），并写入 UTF-8 文件名标志 */
function zipStore(entries) {
  const te = new TextEncoder();
  const d = new Date();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const chunks = [];
  const central = [];
  let offset = 0;

  entries.forEach(({ name, data }) => {
    const nb = te.encode(name);
    const crc = crc32(data);

    const local = new Uint8Array(30 + nb.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);      // 文件名按 UTF-8 编码
    lv.setUint16(8, 0, true);           // store
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nb.length, true);
    local.set(nb, 30);

    const cen = new Uint8Array(46 + nb.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, offset, true);
    cen.set(nb, 46);

    chunks.push(local, data);
    central.push(cen);
    offset += local.length + data.length;
  });

  const cd = new Uint8Array(central.reduce((s, c) => s + c.length, 0));
  let cp = 0;
  central.forEach((c) => { cd.set(c, cp); cp += c.length; });

  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, central.length, true);
  ev.setUint16(10, central.length, true);
  ev.setUint32(12, cd.length, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cd.length + 22);
  let op = 0;
  chunks.forEach((c) => { out.set(c, op); op += c.length; });
  out.set(cd, op);
  out.set(end, op + cd.length);
  return out;
}

/* 按颜色归组，按件数从多到少排序（编号即打印顺序） */
function splitGroups() {
  const visible = S.parts.filter((p) => !S.hidden.has(p.id));
  const groups = new Map();
  visible.forEach((p) => {
    const hex = S.colors[p.id].toUpperCase();
    if (!groups.has(hex)) groups.set(hex, []);
    groups.get(hex).push(p);
  });
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .map(([hex, parts], i) => ({ hex, parts, label: colorLabel(hex), order: i + 1 }));
}

/* 生成 { 文件名 -> 3MF 字节 } 与打包后的 ZIP */
async function buildSplitBundle(onStep) {
  const groups = splitGroups();
  const files = [];
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (onStep) await onStep(g, i, groups.length);
    const bytes = await buildProject3MF({
      keepParts: g.parts,
      colors: [g.hex],
      slotByPart: new Map(g.parts.map((p) => [p.id, 1])),
      dropUnusedGeometry: true,
      title: `${modelMeta.name} · ${g.label} · ${g.parts.length} 件`,
    });
    files.push({
      name: `${modelTag()}-${String(g.order).padStart(2, '0')}-${safeFileName(g.label)}-${g.parts.length}件.3mf`,
      bytes,
    });
  }
  const zip = zipStore(files.map((f) => ({ name: f.name, data: f.bytes })));
  return { groups, files, zip };
}

async function exportSplit3MF() {
  const btn = $('#splitBtn');
  const hint = $('#splitHint');
  const idle = hint.textContent;
  if (!S.parts.some((p) => !S.hidden.has(p.id))) {
    toast('没有可导出的零件，先显示零件再拆分');
    return;
  }
  btn.classList.add('busy');
  try {
    const { groups, zip } = await buildSplitBundle(async (g, i, total) => {
      hint.textContent = `${total} 色 · 正在写入 ${i + 1}/${total}：${g.label} ${g.parts.length} 件`;
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    });
    const stamp = new Date();
    const pad = (v) => String(v).padStart(2, '0');
    const name = `${modelTag()}-拆分配色-${groups.length}色-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}.zip`;
    saveBlob(new Blob([zip], { type: 'application/zip' }), name);
    toast(`已按颜色拆成 ${groups.length} 个 3MF（${(zip.length / 1048576).toFixed(1)} MB），打包为 ZIP`);
  } catch (err) {
    console.error(err);
    toast('拆分导出失败：' + err.message);
  } finally {
    btn.classList.remove('busy');
    hint.textContent = idle;
  }
}

$('#splitBtn').addEventListener('click', exportSplit3MF);

/* 单个零件 3MF */
function part3MF(p) {
  const pos = new Float32Array(S.meshBuffer, p.offset, p.verts * 3);
  const idx = new Uint32Array(S.meshBuffer, p.offset + p.verts * 12, p.tris * 3);
  // glTF(Y-up) -> 3MF(Z-up)
  const verts = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
  for (let i = 0; i < p.verts; i++) {
    const x = pos[i * 3], y = -pos[i * 3 + 2], z = pos[i * 3 + 1];
    verts.push([x, y, z]);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
  }
  const dx = 128 - (minX + maxX) / 2;
  const dy = 128 - (minY + maxY) / 2;
  const dz = -minZ;

  let vx = '';
  verts.forEach(([x, y, z]) => {
    vx += `<vertex x="${(x + dx).toFixed(3)}" y="${(y + dy).toFixed(3)}" z="${(z + dz).toFixed(3)}"/>`;
  });
  const hex = S.colors[p.id].replace('#', '').toUpperCase();
  let tx = '';
  for (let i = 0; i < idx.length; i += 3) {
    tx += `<triangle v1="${idx[i]}" v2="${idx[i + 1]}" v3="${idx[i + 2]}" p1="0"/>`;
  }

  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <metadata name="Title">${escapeXml(modelMeta.name + ' · 零件' + p.id + ' · ' + p.name)}</metadata>
 <metadata name="Application">Fangqiong Configurator</metadata>
 <resources>
  <basematerials id="1"><base name="${hex}" displaycolor="#${hex}FF"/></basematerials>
  <object id="2" type="model" pid="1" pindex="0">
   <mesh>
    <vertices>${vx}</vertices>
    <triangles>${tx}</triangles>
   </mesh>
  </object>
 </resources>
 <build><item objectid="2"/></build>
</model>`;

  const settings = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="2">
    <metadata key="name" value="${escapeXml('零件' + String(p.id).padStart(2, '0') + ' · ' + p.name)}"/>
    <metadata key="extruder" value="1"/>
    <part id="1" subtype="normal_part">
      <metadata key="name" value="${escapeXml(p.file)}"/>
      <metadata key="matrix" value="1 0 0 0 1 0 0 0 1 0 0 0"/>
    </part>
  </object>
</config>`;

  const files = {
    '[Content_Types].xml': enc(`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
 <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
 <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`),
    '_rels/.rels': enc(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
 <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`),
    '3D/3dmodel.model': enc(model),
    'Metadata/model_settings.config': enc(settings),
  };
  return zipSync(files, { level: 6 });
}

function downloadPartAction(p) {
  try {
    const out = part3MF(p);
    saveBlob(new Blob([out], { type: 'application/octet-stream' }),
      `${modelTag()}-零件${String(p.id).padStart(2, '0')}-${p.name.replace(/[\\/:*?"<>|]/g, '_')}.3mf`);
    toast(`已导出零件 ${p.id}（${(out.length / 1048576).toFixed(2)} MB）`);
  } catch (err) {
    console.error(err);
    toast('单件导出失败：' + err.message);
  }
}

/* 方案 JSON */
$('#exportScheme').addEventListener('click', () => {
  const data = {
    format: 'fangqiong-color-scheme',
    version: 1,
    model: modelMeta.id,
    savedAt: new Date().toISOString(),
    colors: S.colors,
    hidden: [...S.hidden],
  };
  saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    `${modelTag()}-配色方案-${Date.now().toString().slice(-6)}.json`);
  toast('配色方案已导出');
});

$('#importScheme').addEventListener('click', () => $('#schemeFile').click());
$('#schemeFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.colors) throw new Error('缺少 colors 字段');
    pushUndo();
    Object.entries(data.colors).forEach(([id, hex]) => {
      const p = S.byId.get(Number(id));
      if (!p || !/^#[0-9a-f]{6}$/i.test(hex)) return;
      S.colors[p.id] = hex.toLowerCase();
    });
    S.hidden = new Set((data.hidden || []).filter((id) => S.byId.has(Number(id))).map(Number));
    S.parts.forEach((p) => {
      const hex = S.colors[p.id];
      p.material.color.set(hex);
      p.material.metalness = METALLIC.has(hex) ? 0.72 : 0.04;
      p.material.roughness = METALLIC.has(hex) ? 0.32 : 0.62;
      const r = S.rows.get(p.id);
      if (r) r.chip.style.background = hex;
    });
    syncVisibility();
    refreshSelection();
    commitActivePreset();
    updatePresetState();
    persist();
    toast('已导入配色方案');
  } catch (err) {
    toast('导入失败：' + err.message);
  } finally {
    e.target.value = '';
  }
});

$('#downloadBtn').addEventListener('click', export3MF);

/* ------------------------------------------------------------------ 工具 */
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

/* 快捷键 */
window.addEventListener('keydown', (e) => {
  if (!$('#confirmModal').hidden) {
    if (e.key === 'Escape') { e.preventDefault(); closeConfirm(false); }
    return;
  }
  const typing = /^(INPUT|TEXTAREA)$/.test(e.target.tagName);
  if (typing) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  } else if (e.key === 'Escape') {
    clearSelection();
  } else if (e.key.toLowerCase() === 'h') {
    hideSelected();
  } else if (e.key.toLowerCase() === 'f' && S.selected.size === 1) {
    focusPart(S.byId.get([...S.selected][0]));
  } else if (e.key === '1') applyPreset(presets[0].id);
  else if (e.key === '2' && presets[1]) applyPreset(presets[1].id);
  else if (e.key === '3' && presets[2]) applyPreset(presets[2].id);
  else if (e.key === '4' && presets[3]) applyPreset(presets[3].id);
});

/* 尺寸 */
function resize() {
  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (!userMoved && modelMeta) frameView(currentView, true);
}
new ResizeObserver(resize).observe(wrap);
window.addEventListener('resize', resize);

/* 主循环 */
const clock = new THREE.Clock();
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (Math.abs(S.explode - S.explodeTarget) > 0.05) {
    S.explode += (S.explodeTarget - S.explode) * Math.min(1, dt * 7);
    S.parts.forEach((p) => {
      const k = S.explode / 100;
      p.mesh.position.set(p.explode[0] * k, p.explode[1] * k, p.explode[2] * k);
    });
    if (!userMoved) {
      frameView(currentView, true);
    } else {
      // 用户自己转过视角：不抢他的角度，只沿视线后退，保证爆炸后整机不出框
      const dir = new THREE.Vector3().subVectors(camera.position, controls.target);
      const cur = dir.length();
      if (cur > 1e-3) {
        dir.divideScalar(cur);
        const need = fitDistance(dir) * 1.04;
        if (cur < need) camera.position.copy(controls.target).addScaledVector(dir, need);
      }
    }
  }
  syncDisplay();
  controls.update();
  renderer.render(scene, camera);
}

/* 自动化/调试接口：供本地脚本校验导出结果 */
window.fangqiong = {
  buildExport3MF, buildProject3MF, buildSplitBundle, zipStore, splitGroups, part3MF, unzipSync, zipSync,
  camera, renderer, scene, controls, frameView,
  get state() { return S; },
  get meta() { return modelMeta; },
};

boot().catch((err) => {
  console.error(err);
  $('#loadText').textContent = '载入失败：' + err.message;
});
