import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  GEOMETRY_EPSILON,
  ROOM_DEFAULTS,
  buildRoomPolygon,
  findFreePlacement,
  findItemCollisions,
  findRoomCollision,
  formatCm,
  formatMoney,
  itemCollidesColumns,
  itemUnitPrice,
  normalizeAngle,
  pointInPolygon,
  polygonArea,
  polygonBounds,
  polygonPerimeter,
  projectSignature,
} from '@planner/shared';
import { apiFetch, apiFetchFull } from '../lib/api.js';

const RENDER_PRESETS = [
  { id: 'economy', label: 'Эконом', passes: 3, bufferScale: 0.5 },
  { id: 'standard', label: 'Стандарт', passes: 6, bufferScale: 0.65 },
  { id: 'quality', label: 'Качество', passes: 10, bufferScale: 0.75 },
  { id: 'max', label: 'Максимум', passes: 16, bufferScale: 0.9 },
];
const RENDER_LOCAL_KEY = 'planner-render-settings';
const clampPasses = (value) => Math.min(16, Math.max(2, Number(value) || 6));
const clampScale = (value) => Math.min(1, Math.max(0.4, Number(value) || 0.65));
const clampSoft = (value) => Math.min(2, Math.max(0.5, Number(value) || 1));
const clampPost = (value) => Math.min(2, Math.max(0, Number(value) || 1));
import Icon from '../components/Icon.jsx';
import RoomScheme from '../components/RoomScheme.jsx';
import Plan2D from '../planner/Plan2D.jsx';
const Scene3D = lazy(() => import('../planner/Scene3D.jsx'));
import { usePlannerStore } from '../planner/usePlannerStore.js';

function flatten(nodes, depth = 0) {
  return nodes.flatMap((node) => [{ ...node, depth }, ...flatten(node.children || [], depth + 1)]);
}

function defaultOptions(product) {
  return (product.options || []).flatMap((option) => {
    const value = (option.values || []).find((item) => item.isDefault) || (option.values || [])[0];
    return value ? [{ propertyId: option.propertyId, paramId: value.paramId }] : [];
  });
}

function emptyRoom() {
  return {
    shape: 'rect',
    widthCm: 420,
    depthCm: 360,
    legWidthCm: 180,
    legDepthCm: 160,
    ceilingHeightCm: ROOM_DEFAULTS.ceilingHeightCm,
    columns: [],
  };
}

function makeColumnId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return `col-${crypto.randomUUID()}`;
  return `col-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function validateRoomForm(form) {
  const width = Number(form.widthCm);
  const depth = Number(form.depthCm);
  const ceiling = Number(form.ceilingHeightCm);
  if (!(width >= 50) || !(depth >= 50)) return 'Минимальный размер помещения — 50 × 50 см.';
  if (width > 5000 || depth > 5000) return 'Максимальный размер помещения — 5000 × 5000 см.';
  if (!(ceiling >= 150) || ceiling > 1000) return 'Высота потолка должна быть от 150 до 1000 см.';
  if (form.shape === 'l') {
    const legWidth = Number(form.legWidthCm);
    const legDepth = Number(form.legDepthCm);
    if (!(legWidth >= 40) || !(legDepth >= 40)) {
      return 'Ширина и глубина выступа Г-формы должны быть не меньше 40 см.';
    }
    if (legWidth > width - 40 || legDepth > depth - 40) {
      return 'У Г-формы должно оставаться не менее 40 см до противоположной стены.';
    }
  }
  return '';
}

function normalizeRoomFromForm(form) {
  const shape = form.shape === 'l' ? 'l' : 'rect';
  const widthCm = Math.max(50, Number(form.widthCm) || 420);
  const depthCm = Math.max(50, Number(form.depthCm) || 360);
  const legWidthCm = shape === 'l'
    ? Math.min(Math.max(40, Number(form.legWidthCm) || 40), widthCm - 40)
    : Number(form.legWidthCm) || Math.min(180, widthCm / 2);
  const legDepthCm = shape === 'l'
    ? Math.min(Math.max(40, Number(form.legDepthCm) || 40), depthCm - 40)
    : Number(form.legDepthCm) || Math.min(160, depthCm / 2);
  const ceilingHeightCm = Math.max(150, Number(form.ceilingHeightCm) || ROOM_DEFAULTS.ceilingHeightCm);
  const columns = (form.columns || []).map((column, index) => ({
    id: column.id || `col-${Date.now()}-${index}`,
    x: Number(column.x) || 0,
    z: Number(column.z) || 0,
    widthCm: Math.max(5, Number(column.widthCm) || 30),
    depthCm: Math.max(5, Number(column.depthCm) || 30),
    rotationDeg: normalizeAngle(Number(column.rotationDeg) || 0),
    ...(Number(column.heightCm) > 0 ? { heightCm: Number(column.heightCm) } : {}),
  }));
  const next = {
    shape,
    widthCm,
    depthCm,
    legWidthCm,
    legDepthCm,
    ceilingHeightCm,
    columns,
  };
  return { ...next, polygon: buildRoomPolygon(next) };
}

function findColumnSpot(draft, columns = [], size = 40) {
  const polygon = buildRoomPolygon(draft);
  if (!polygon.length) return null;
  const bounds = polygonBounds(polygon);
  const half = size / 2;
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerZ = (bounds.minZ + bounds.maxZ) / 2;
  let best = null;
  for (let x = bounds.minX + half; x <= bounds.maxX - half; x += 10) {
    for (let z = bounds.minZ + half; z <= bounds.maxZ - half; z += 10) {
      if (!pointInPolygon([x, z], polygon)) continue;
      const overlaps = columns.some((column) => {
        const otherW = Math.max(5, Number(column.widthCm) || 30);
        const otherD = Math.max(5, Number(column.depthCm) || 30);
        return (
          Math.abs((Number(column.x) || 0) - x) < (otherW + size) / 2 + 5 &&
          Math.abs((Number(column.z) || 0) - z) < (otherD + size) / 2 + 5
        );
      });
      if (overlaps) continue;
      const distance = (x - centerX) ** 2 + (z - centerZ) ** 2;
      if (!best || distance < best.distance) best = { x, z, distance };
    }
  }
  return best ? { x: Math.round(best.x), z: Math.round(best.z) } : null;
}

function RoomEditor({ initial, onSave, onCancel, title, withScheme = false }) {
  const [form, setForm] = useState(() => ({ ...emptyRoom(), ...(initial || {}) }));
  const polygon = useMemo(() => buildRoomPolygon(form), [form]);
  const area = polygonArea(polygon) / 10000;
  const perimeter = polygonPerimeter(polygon) / 100;
  const validationError = validateRoomForm(form);
  const invalid = Boolean(validationError);

  function field(name, value) {
    setForm((current) => ({ ...current, [name]: value }));
  }

  function addColumn() {
    setForm((current) => {
      const spot = findColumnSpot(current, current.columns || [], 40) || {
        x: Math.round((Number(current.widthCm) || 420) / 2),
        z: Math.round((Number(current.depthCm) || 360) / 2),
      };
      return {
        ...current,
        columns: [
          ...(current.columns || []),
          {
            id: makeColumnId(),
            x: spot.x,
            z: spot.z,
            widthCm: 40,
            depthCm: 40,
            rotationDeg: 0,
          },
        ],
      };
    });
  }

  function updateColumn(index, patch) {
    setForm((current) => ({
      ...current,
      columns: (current.columns || []).map((column, columnIndex) =>
        columnIndex === index ? { ...column, ...patch } : column,
      ),
    }));
  }

  function removeColumn(index) {
    setForm((current) => ({
      ...current,
      columns: (current.columns || []).filter((_, columnIndex) => columnIndex !== index),
    }));
  }

  function submit(event) {
    event.preventDefault();
    if (invalid) return;
    onSave(normalizeRoomFromForm(form));
  }

  const formCard = (
    <form className="card form room-editor" onSubmit={submit}>
      <div className="room-editor-head">
        <div>
          <p className="eyebrow">Помещение</p>
          <h2>{title}</h2>
        </div>
        <span className="badge">
          {area.toFixed(2)} м² · {perimeter.toFixed(1)} м
        </span>
      </div>

      <div className="segmented" role="group" aria-label="Форма помещения">
        <button
          type="button"
          className={form.shape === 'rect' ? 'seg active' : 'seg'}
          onClick={() => field('shape', 'rect')}
        >
          Прямоугольное
        </button>
        <button
          type="button"
          className={form.shape === 'l' ? 'seg active' : 'seg'}
          onClick={() => field('shape', 'l')}
        >
          Г-образное
        </button>
      </div>

      <div className="grid2">
        <label>
          Ширина, см
          <input
            type="number"
            min="50"
            value={form.widthCm}
            onChange={(event) => field('widthCm', event.target.value)}
          />
        </label>
        <label>
          Глубина, см
          <input
            type="number"
            min="50"
            value={form.depthCm}
            onChange={(event) => field('depthCm', event.target.value)}
          />
        </label>
        {form.shape === 'l' && (
          <>
            <label>
              Ширина выступа, см
              <input
                type="number"
                min="40"
                value={form.legWidthCm}
                onChange={(event) => field('legWidthCm', event.target.value)}
              />
            </label>
            <label>
              Глубина выступа, см
              <input
                type="number"
                min="40"
                value={form.legDepthCm}
                onChange={(event) => field('legDepthCm', event.target.value)}
              />
            </label>
          </>
        )}
        <label>
          Высота потолка, см
          <input
            type="number"
            min="150"
            max="1000"
            value={form.ceilingHeightCm}
            onChange={(event) => field('ceilingHeightCm', event.target.value)}
          />
        </label>
      </div>

      <div className="room-columns">
        <div className="room-columns-head">
          <div>
            <strong>Колонны</strong>
            <small className="muted">Препятствия на плане и в 3D</small>
          </div>
          <button className="button button-ghost button-small" type="button" onClick={addColumn}>
            <Icon name="plus" size={13} /> Добавить колонну
          </button>
        </div>
        {(form.columns || []).length === 0 && (
          <p className="muted small">Колонн нет. Добавьте, если в помещении есть выступы или опоры.</p>
        )}
        {(form.columns || []).map((column, index) => (
          <div className="column-row" key={column.id || index}>
            <label>
              X, см
              <input
                type="number"
                value={column.x}
                onChange={(event) => updateColumn(index, { x: event.target.value })}
              />
            </label>
            <label>
              Z, см
              <input
                type="number"
                value={column.z}
                onChange={(event) => updateColumn(index, { z: event.target.value })}
              />
            </label>
            <label>
              Ширина, см
              <input
                type="number"
                min="5"
                value={column.widthCm}
                onChange={(event) => updateColumn(index, { widthCm: event.target.value })}
              />
            </label>
            <label>
              Глубина, см
              <input
                type="number"
                min="5"
                value={column.depthCm}
                onChange={(event) => updateColumn(index, { depthCm: event.target.value })}
              />
            </label>
            <label>
              Угол, °
              <input
                type="number"
                value={column.rotationDeg ?? 0}
                onChange={(event) => updateColumn(index, { rotationDeg: event.target.value })}
              />
            </label>
            <button
              className="button button-ghost button-small danger column-remove"
              type="button"
              aria-label="Удалить колонну"
              title="Удалить колонну"
              onClick={() => removeColumn(index)}
            >
              <Icon name="trash" size={13} />
            </button>
          </div>
        ))}
      </div>

      {invalid && <div className="alert alert-error">{validationError}</div>}

      <div className="actions room-editor-actions">
        <button className="button" type="submit" disabled={invalid}>
          Применить
        </button>
        {onCancel && (
          <button className="button button-ghost" type="button" onClick={onCancel}>
            Отмена
          </button>
        )}
      </div>
    </form>
  );

  if (!withScheme) return formCard;

  return (
    <div className="room-setup-grid">
      <aside className="card room-preview-card">
        <div className="panel-head">
          <div>
            <p className="eyebrow">Предпросмотр</p>
            <h2>Схема помещения</h2>
          </div>
          <span className="badge">2D / 3D</span>
        </div>
        <RoomScheme room={{ ...form, polygon }} />
        <div className="room-preview-notes">
          <div>
            <span>1</span>
            <p>Задайте размеры и колонны — схема обновится сразу.</p>
          </div>
          <div>
            <span>2</span>
            <p>Добавьте мебель из каталога и расставьте на 2D-плане.</p>
          </div>
          <div>
            <span>3</span>
            <p>Оформите заказ и получите PDF с 3D-видами.</p>
          </div>
        </div>
      </aside>
      {formCard}
    </div>
  );
}

export default function PlannerPage() {
  const navigate = useNavigate();
  const room = usePlannerStore((state) => state.room);
  const items = usePlannerStore((state) => state.items);
  const selectedIds = usePlannerStore((state) => state.selectedIds);
  const setRoom = usePlannerStore((state) => state.setRoom);
  const addItem = usePlannerStore((state) => state.addItem);
  const updateItem = usePlannerStore((state) => state.updateItem);
  const commitItems = usePlannerStore((state) => state.commitItems);
  const select = usePlannerStore((state) => state.select);
  const removeSelected = usePlannerStore((state) => state.removeSelected);
  const duplicateSelected = usePlannerStore((state) => state.duplicateSelected);
  const rotateSelected = usePlannerStore((state) => state.rotateSelected);
  const setQuantity = usePlannerStore((state) => state.setQuantity);
  const setItemOptions = usePlannerStore((state) => state.setItemOptions);
  const toggleLock = usePlannerStore((state) => state.toggleLock);
  const pasteItems = usePlannerStore((state) => state.pasteItems);
  const alignSelected = usePlannerStore((state) => state.alignSelected);
  const pushSelectedToWall = usePlannerStore((state) => state.pushSelectedToWall);
  const undo = usePlannerStore((state) => state.undo);
  const redo = usePlannerStore((state) => state.redo);
  const remoteSceneId = usePlannerStore((state) => state.remoteSceneId);
  const remoteSceneTitle = usePlannerStore((state) => state.remoteSceneTitle);
  const setRemoteScene = usePlannerStore((state) => state.setRemoteScene);
  const loadProject = usePlannerStore((state) => state.loadProject);
  const clearProject = usePlannerStore((state) => state.clearProject);

  const [tree, setTree] = useState([]);
  const [products, setProducts] = useState([]);
  const [sectionId, setSectionId] = useState(null);
  const [search, setSearch] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [addingId, setAddingId] = useState(null);
  const [viewMode, setViewMode] = useState('split');
  const [showWalls, setShowWalls] = useState(true);
  const [renderPreview, setRenderPreview] = useState(null);
  const [rendering, setRendering] = useState(false);
  const [renderPct, setRenderPct] = useState(0);
  const [renderSettingsOpen, setRenderSettingsOpen] = useState(false);
  const [adminRender, setAdminRender] = useState(null);
  const [localRender, setLocalRender] = useState(() => {
    try {
      const raw = JSON.parse(localStorage.getItem(RENDER_LOCAL_KEY) || 'null');
      if (raw && Number.isFinite(raw.passes)) return raw;
    } catch {
      // повреждённые личные настройки игнорируем
    }
    return null;
  });
  const renderSettingsRef = useRef(null);
  const [roomEditorOpen, setRoomEditorOpen] = useState(!room);
  const [roomDraft, setRoomDraft] = useState(null);
  const [selectedColumnId, setSelectedColumnId] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [sceneSaving, setSceneSaving] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState('');
  const [shareBusy, setShareBusy] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [drafts, setDrafts] = useState([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  const [draftBusy, setDraftBusy] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState(() => new Set());
  const sceneRef = useRef(null);
  const popoverRef = useRef(null);
  const projectMenuRef = useRef(null);
  const activeInspectorRef = useRef(null);
  const clipboardRef = useRef(null);
  const catalogCollapsedInitRef = useRef(false);

  const roomEditing = Boolean(roomDraft);
  const activeRoom = useMemo(
    () => (roomDraft ? { ...roomDraft, polygon: buildRoomPolygon(roomDraft) } : room),
    [roomDraft, room],
  );
  const flatSections = useMemo(() => flatten(tree), [tree]);
  const sectionTreeMeta = useMemo(() => {
    const byId = new Map(flatSections.map((section) => [section.id, section]));
    const hasChildren = new Set();
    for (const section of flatSections) {
      if (section.parentId) hasChildren.add(section.parentId);
    }
    return { byId, hasChildren };
  }, [flatSections]);

  // Пользовательский каталог по умолчанию свёрнут: видны только верхние разделы.
  useEffect(() => {
    if (!flatSections.length || catalogCollapsedInitRef.current) return;
    catalogCollapsedInitRef.current = true;
    const parentIds = new Set();
    for (const section of flatSections) {
      if (section.parentId) parentIds.add(section.parentId);
    }
    setCollapsedSections(parentIds);
  }, [flatSections]);

  function isSectionHidden(section) {
    let parentId = section.parentId;
    while (parentId) {
      if (collapsedSections.has(parentId)) return true;
      parentId = sectionTreeMeta.byId.get(parentId)?.parentId;
    }
    return false;
  }

  function isDescendantSection(sectionIdToCheck, ancestorId) {
    let current = sectionTreeMeta.byId.get(sectionIdToCheck);
    while (current?.parentId) {
      if (current.parentId === ancestorId) return true;
      current = sectionTreeMeta.byId.get(current.parentId);
    }
    return false;
  }

  function toggleSectionCollapse(sectionIdToToggle) {
    const willCollapse = !collapsedSections.has(sectionIdToToggle);
    setCollapsedSections((current) => {
      const next = new Set(current);
      if (next.has(sectionIdToToggle)) next.delete(sectionIdToToggle);
      else next.add(sectionIdToToggle);
      return next;
    });
    if (willCollapse && sectionId && isDescendantSection(sectionId, sectionIdToToggle)) {
      setSectionId(null);
      setSearch('');
    }
  }

  function applyLocalRender(patch) {
    setLocalRender((prev) => {
      const next = { passes: 6, bufferScale: 0.65, lightSoftness: 1, postIntensity: 1, ...(prev || {}), ...patch };
      try {
        localStorage.setItem(RENDER_LOCAL_KEY, JSON.stringify(next));
      } catch {
        // хранилище может быть недоступно
      }
      return next;
    });
  }

  function resetLocalRender() {
    try {
      localStorage.removeItem(RENDER_LOCAL_KEY);
    } catch {
      // ignore
    }
    setLocalRender(null);
    setNotice('Настройки рендера сброшены — применяются админские по умолчанию.');
  }

  function openRenderSettings() {
    setRenderSettingsOpen((value) => !value);
    if (!adminRender) {
      apiFetch('/api/config')
        .then((config) => setAdminRender(config?.settings?.render || null))
        .catch(() => setAdminRender(null));
    }
  }

  // Закрытие попапа кликом снаружи и по Escape.
  useEffect(() => {
    if (!renderSettingsOpen) return undefined;
    const onPointerDown = (event) => {
      if (renderSettingsRef.current && !renderSettingsRef.current.contains(event.target)) {
        setRenderSettingsOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setRenderSettingsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [renderSettingsOpen]);

  // Закрытие меню «Проект» кликом снаружи и по Escape.
  useEffect(() => {
    if (!projectMenuOpen) return undefined;
    const onPointerDown = (event) => {
      if (projectMenuRef.current && !projectMenuRef.current.contains(event.target)) {
        setProjectMenuOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setProjectMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [projectMenuOpen]);

  const effectiveRender = localRender || adminRender || {};
  const effPasses = clampPasses(effectiveRender.passes);
  const effScale = clampScale(effectiveRender.bufferScale);
  const effSoft = clampSoft(effectiveRender.lightSoftness);
  const effPost = clampPost(effectiveRender.postIntensity);
  const activePreset = RENDER_PRESETS.find(
    (preset) => preset.passes === effPasses && preset.bufferScale === effScale,
  );

  async function handleRender() {
    setRendering(true);
    setRenderPct(0);
    try {
      // Личные настройки (из этого браузера) перекрывают админские.
      let settings = localRender;
      if (!settings) {
        const config = await apiFetch('/api/config').catch(() => null);
        settings = config?.settings?.render || {};
      }
      const options = {
        passes: clampPasses(settings.passes || 6),
        bufferScale: clampScale(settings.bufferScale || 0.65),
        lightSoftness: clampSoft(settings.lightSoftness || 1),
        postIntensity: clampPost(settings.postIntensity || 1),
        onProgress: (fraction) => setRenderPct(Math.round(fraction * 100)),
      };
      const cap = await sceneRef.current?.renderSnapshot?.(options);
      if (!cap?.dataUrl) {
        setNotice('Не удалось выполнить рендер.');
        return;
      }
      const signature = projectSignature(room, items);
      sessionStorage.setItem(
        'planner-render',
        JSON.stringify({
          dataUrl: cap.dataUrl,
          camera: cap.camera,
          width: cap.width,
          height: cap.height,
          signature,
          savedAt: new Date().toISOString(),
        }),
      );
      setRenderPreview({ dataUrl: cap.dataUrl, width: cap.width, height: cap.height });
      setNotice('Рендер готов — мягкие тени, этот вид попадёт в PDF заказа.');
    } finally {
      setRendering(false);
      setRenderPct(0);
    }
  }

  useEffect(() => {
    let cancelled = false;

    async function loadCatalog() {
      const [treeData, firstPage] = await Promise.all([
        apiFetch('/api/catalog/tree'),
        apiFetchFull('/api/catalog/products?limit=100&page=1'),
      ]);
      const allProducts = [...firstPage.data];
      const total = firstPage.meta?.total || allProducts.length;
      for (let page = 2; allProducts.length < total; page += 1) {
        const nextPage = await apiFetchFull(`/api/catalog/products?limit=100&page=${page}`);
        allProducts.push(...nextPage.data);
        if (!nextPage.data.length) break;
      }
      if (cancelled) return;
      setTree(treeData);
      setProducts(allProducts);
    }

    loadCatalog()
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setCatalogLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (room) setRoomEditorOpen(false);
  }, [room]);

  useEffect(() => {
    function onKeyDown(event) {
      const tag = event.target?.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
      if (roomEditing) {
        if (event.key === 'Escape') {
          event.preventDefault();
          setRoomDraft(null);
          setSelectedColumnId(null);
          setError('');
        } else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedColumnId) {
          event.preventDefault();
          setRoomDraft((current) => (current
            ? { ...current, columns: (current.columns || []).filter((column) => column.id !== selectedColumnId) }
            : current));
          setSelectedColumnId(null);
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        duplicateSelected();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        const state = usePlannerStore.getState();
        clipboardRef.current = state.items
          .filter((item) => state.selectedIds.includes(item.id))
          .map((item) => ({ ...item, selectedOptions: [...(item.selectedOptions || [])] }));
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
        event.preventDefault();
        pasteItems(clipboardRef.current);
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedIds.length) {
          event.preventDefault();
          removeSelected();
        }
      } else if (event.key === 'Escape') {
        select(null);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [duplicateSelected, pasteItems, redo, removeSelected, roomEditing, select, selectedColumnId, selectedIds.length, undo]);

  const activeSection = useMemo(
    () => flatSections.find((section) => section.id === sectionId) || null,
    [flatSections, sectionId],
  );

  const sectionProductCounts = useMemo(() => {
    const counts = new Map();
    for (const section of flatSections) {
      const ids = new Set([section.id]);
      const stack = [section.id];
      while (stack.length) {
        const current = stack.pop();
        for (const node of flatSections) {
          if (node.parentId === current && !ids.has(node.id)) {
            ids.add(node.id);
            stack.push(node.id);
          }
        }
      }
      counts.set(section.id, products.filter((product) => ids.has(product.sectionId)).length);
    }
    return counts;
  }, [flatSections, products]);

  const visibleProducts = useMemo(() => {
    if (!sectionId) return [];
    const query = search.trim().toLowerCase();
    const sectionIds = new Set([sectionId]);
    const stack = [sectionId];
    while (stack.length) {
      const current = stack.pop();
      for (const node of flatSections) {
        if (node.parentId === current && !sectionIds.has(node.id)) {
          sectionIds.add(node.id);
          stack.push(node.id);
        }
      }
    }
    return products.filter((product) => {
      if (!sectionIds.has(product.sectionId)) return false;
      if (!query) return true;
      return (
        product.name.toLowerCase().includes(query) ||
        String(product.sku || '')
          .toLowerCase()
          .includes(query)
      );
    });
  }, [products, sectionId, flatSections, search]);

  useEffect(() => {
    activeInspectorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedIds[0]]);

  useEffect(() => {
    if (sectionId === null) return undefined;

    function onPointerDown(event) {
      if (popoverRef.current?.contains(event.target)) return;
      if (event.target.closest?.('.catalog-tree-row')) return;
      setSectionId(null);
    }

    function onEscape(event) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setSectionId(null);
    }

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onEscape, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onEscape, true);
    };
  }, [sectionId]);

  const selectedItem = items.find((item) => item.id === selectedIds[0]) || null;
  const selectedProduct = selectedItem?.product;

  const collisionInfo = useMemo(() => {
    const result = new Map();
    if (!activeRoom) return result;
    const columns = activeRoom.columns || [];
    for (const item of items) {
      if (findRoomCollision(item, activeRoom.polygon)) result.set(item.id, 'OUTSIDE_ROOM');
      else if (itemCollidesColumns(item, columns)) result.set(item.id, 'COLUMN_OVERLAP');
    }
    for (const id of findItemCollisions(items, GEOMETRY_EPSILON, columns)) {
      result.set(id, result.get(id) || 'ITEM_OVERLAP');
    }
    return result;
  }, [items, activeRoom]);

  const warningList = useMemo(() => {
    const list = [];
    for (const [id, code] of collisionInfo) {
      const item = items.find((entry) => entry.id === id);
      list.push({
        id,
        code,
        text:
          code === 'OUTSIDE_ROOM'
            ? `${item?.product?.name || 'Предмет'} выходит за границы помещения`
            : code === 'COLUMN_OVERLAP'
              ? `${item?.product?.name || 'Предмет'} пересекается с колонной`
              : `${item?.product?.name || 'Предмет'} пересекается с другим предметом`,
      });
    }
    return list;
  }, [collisionInfo, items]);

  const totalKopecks = useMemo(
    () =>
      items.reduce(
        (sum, item) =>
          sum + itemUnitPrice(item.product, item.selectedOptions) * Number(item.quantity || 1),
        0,
      ),
    [items],
  );

  function toggleSection(section) {
    setSectionId((current) => (current === section.id ? null : section.id));
    setSearch('');
  }

  function closeSection() {
    setSectionId(null);
    setSearch('');
  }

  async function handleAdd(productSummary) {
    if (!room) {
      setRoomEditorOpen(true);
      setNotice('Сначала задайте помещение');
      return;
    }
    setAddingId(productSummary.publicId);
    setError('');
    try {
      const product = await apiFetch(`/api/catalog/products/${productSummary.publicId}`);
      const placement = findFreePlacement(product, room.polygon, items, 10, room.columns || []);
      addItem(product, {
        ...placement,
        rotationDeg: 0,
        quantity: 1,
        selectedOptions: defaultOptions(product),
      });
      const candidate = {
        ...placement,
        id: 'new',
        widthCm: product.widthCm,
        depthCm: product.depthCm,
        rotationDeg: 0,
      };
      const collides =
        findRoomCollision(candidate, room.polygon) || itemCollidesColumns(candidate, room.columns || []);
      setNotice(
        collides
          ? 'Свободное место не найдено — предмет добавлен в центр'
          : `«${product.name}» добавлен на план`,
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setAddingId(null);
    }
  }

  function applyRoom(nextRoom) {
    setRoom(nextRoom);
    setRoomEditorOpen(false);
    setRoomDraft(null);
    setSelectedColumnId(null);
    setNotice('Помещение обновлено');
  }

  function startRoomEditing() {
    if (!room) {
      setRoomEditorOpen(true);
      return;
    }
    select(null);
    setSelectedColumnId(null);
    setSectionId(null);
    setSearch('');
    setRoomEditorOpen(false);
    setError('');
    setNotice('');
    setRoomDraft(normalizeRoomFromForm(room));
    setViewMode((current) => (current === '3d' ? 'split' : current));
  }

  function updateRoomDraft(patch) {
    setRoomDraft((current) => (current ? { ...current, ...patch } : current));
  }

  function updateRoomColumnDraft(id, patch) {
    setRoomDraft((current) => (current
      ? {
          ...current,
          columns: (current.columns || []).map((column) => (
            column.id === id ? { ...column, ...patch } : column
          )),
        }
      : current));
  }

  function addRoomColumnDraft() {
    if (!roomDraft) return;
    const id = makeColumnId();
    const column = { id, x: 0, z: 0, widthCm: 40, depthCm: 40, rotationDeg: 0 };
    setRoomDraft((current) => {
      if (!current) return current;
      const spot = findColumnSpot(current, current.columns || [], 40) || {
        x: Math.round((Number(current.widthCm) || 420) / 2),
        z: Math.round((Number(current.depthCm) || 360) / 2),
      };
      return { ...current, columns: [...(current.columns || []), { ...column, ...spot }] };
    });
    setSelectedColumnId(id);
  }

  function removeRoomColumnDraft(id) {
    setRoomDraft((current) => (current
      ? { ...current, columns: (current.columns || []).filter((column) => column.id !== id) }
      : current));
    setSelectedColumnId((current) => (current === id ? null : current));
  }

  function commitRoomEditing() {
    if (!roomDraft || validateRoomForm(roomDraft)) return;
    const nextRoom = normalizeRoomFromForm(roomDraft);
    setRoom(nextRoom);
    setRoomDraft(null);
    setSelectedColumnId(null);
    setError('');
    setNotice('Помещение обновлено');
  }

  function cancelRoomEditing() {
    setRoomDraft(null);
    setSelectedColumnId(null);
    setError('');
  }

  function updateSelected(patch) {
    if (!selectedItem) return;
    updateItem(selectedItem.id, patch);
  }

  function buildSceneRequest() {
    return {
      title: remoteSceneTitle || `Помещение ${room.widthCm}×${room.depthCm} см`,
      room,
      items: items.map((item) => ({
        productId: item.product.publicId,
        placement: {
          x: item.x,
          z: item.z,
          rotationDeg: item.rotationDeg,
          elevationCm: item.elevationCm || 0,
        },
        quantity: item.quantity,
        options: item.selectedOptions || [],
      })),
      camera: sceneRef.current?.getCamera?.() || null,
      renderSettings: localRender || null,
    };
  }

  async function saveSceneDraft({ silent = false } = {}) {
    if (!room) {
      setError('Сначала задайте помещение');
      return null;
    }
    setSceneSaving(true);
    setError('');
    try {
      const body = buildSceneRequest();
      let scene;
      try {
        scene = remoteSceneId
          ? await apiFetch(`/api/scenes/${remoteSceneId}`, { method: 'PATCH', body })
          : await apiFetch('/api/scenes', { method: 'POST', body });
      } catch (err) {
        if (!remoteSceneId || err.status !== 404) throw err;
        scene = await apiFetch('/api/scenes', { method: 'POST', body });
      }
      setRemoteScene(scene.publicId, scene.title);
      if (!silent) setNotice('Проект сохранён — он доступен в разделе «Проекты»');
      return scene;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setSceneSaving(false);
    }
  }

  async function handleShareScene() {
    setShareBusy(true);
    setShareUrl('');
    const scene = await saveSceneDraft({ silent: true });
    if (scene) {
      setShareUrl(`${window.location.origin}${scene.shareUrl || `/scene/${scene.shareToken}`}`);
      setShareOpen(true);
    }
    setShareBusy(false);
  }

  async function copyShareLink() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setNotice('Ссылка скопирована в буфер обмена');
    } catch {
      setNotice('Скопируйте ссылку вручную');
    }
  }

  async function loadDrafts() {
    setDraftsLoading(true);
    try {
      setDrafts(await apiFetch('/api/scenes'));
    } catch (err) {
      setError(err.message);
    } finally {
      setDraftsLoading(false);
    }
  }

  function openDraftsModal() {
    setDraftsOpen(true);
    loadDrafts();
  }

  async function openDraft(sceneSummary) {
    setDraftBusy(true);
    setError('');
    try {
      const scene = await apiFetch(`/api/scenes/${sceneSummary.publicId}`);
      loadProject(scene.room, scene.items || []);
      setRemoteScene(scene.publicId, scene.title);
      setDraftsOpen(false);
      setSectionId(null);
      if (scene.camera) {
        try {
          sessionStorage.setItem('planner-camera', JSON.stringify(scene.camera));
        } catch {
          // sessionStorage may be unavailable
        }
        window.setTimeout(() => sceneRef.current?.setCamera?.(scene.camera), 280);
      }
      setNotice(`Проект «${scene.title}» загружен`);
    } catch (err) {
      setError(err.message);
    } finally {
      setDraftBusy(false);
    }
  }

  async function removeDraft(sceneSummary) {
    if (!window.confirm(`Удалить проект «${sceneSummary.title}»?`)) return;
    setDraftBusy(true);
    try {
      await apiFetch(`/api/scenes/${sceneSummary.publicId}`, { method: 'DELETE' });
      if (remoteSceneId === sceneSummary.publicId) setRemoteScene(null, '');
      await loadDrafts();
      setNotice('Проект удалён');
    } catch (err) {
      setError(err.message);
    } finally {
      setDraftBusy(false);
    }
  }

  function shareDraft(sceneSummary) {
    setShareUrl(`${window.location.origin}${sceneSummary.shareUrl}`);
    setShareOpen(true);
  }

  function startNewProject() {
    if (room || items.length) {
      const confirmed = window.confirm(
        'Начать новый проект? Текущая расстановка будет очищена. Сохранённые проекты останутся в разделе «Проекты».',
      );
      if (!confirmed) return;
    }
    clearProject();
    setRoomDraft(null);
    setSelectedColumnId(null);
    setRoomEditorOpen(true);
    setSectionId(null);
    setSearch('');
    setError('');
    setNotice('');
    setRenderPreview(null);
    setRendering(false);
    setRenderPct(0);
    setShareOpen(false);
    setProjectMenuOpen(false);
    setDraftsOpen(false);
    setViewMode('split');
    setShowWalls(true);
    try {
      sessionStorage.removeItem('planner-camera');
      sessionStorage.removeItem('planner-render');
    } catch {
      // sessionStorage может быть недоступен
    }
  }

  function goCheckout() {
    if (!items.length) {
      setError('Добавьте хотя бы один предмет');
      return;
    }
    if (warningList.length) {
      setError('Исправьте конфликты на плане перед оформлением');
      return;
    }
    try {
      const camera = sceneRef.current?.getCamera?.();
      if (camera) sessionStorage.setItem('planner-camera', JSON.stringify(camera));
    } catch {
      // camera is optional
    }
    navigate('/checkout');
  }

  if (!room && roomEditorOpen) {
    return (
      <section className="planner planner-setup">
        <div className="hero setup-hero">
          <div>
            <p className="eyebrow">Шаг 1 · помещение</p>
            <h1>Помещение для расстановки</h1>
            <p className="muted">
              Задайте форму, размеры и колонны — схема обновится сразу. Проект сохраняется в браузере автоматически.
            </p>
          </div>
          <span className="setup-hero-badge"><Icon name="box" size={16} /> 2D / 3D</span>
        </div>
        <RoomEditor title="Параметры комнаты" withScheme onSave={applyRoom} />
      </section>
    );
  }

  const roomArea = room ? polygonArea(room.polygon) / 10000 : 0;
  const roomDraftError = roomEditing ? validateRoomForm(roomDraft) : '';

  return (
    <section className="planner">
      <div className="hero compact planner-hero">
        <div className="hero-copy">
          <p className="eyebrow">{roomEditing ? 'Редактирование · помещение' : '3D-планировщик'}</p>
          <div className="hero-meta-line">
            {!roomEditing && (
              <div className="actions hero-project-actions">
                <div className="project-menu" ref={projectMenuRef}>
                  <button
                    className="button button-ghost button-small project-menu-toggle"
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={projectMenuOpen}
                    aria-controls="project-menu-list"
                    onClick={() => setProjectMenuOpen((open) => !open)}
                    title="Действия с проектом"
                  >
                    <Icon name="file" size={13} /> Проект
                    <Icon name="chevron-down" size={12} className="project-menu-caret" />
                  </button>
                  {projectMenuOpen && (
                    <div className="project-menu-list" id="project-menu-list" role="menu" aria-label="Действия с проектом">
                      <button
                        className="project-menu-item"
                        type="button"
                        role="menuitem"
                        disabled={sceneSaving || !room}
                        onClick={() => {
                          setProjectMenuOpen(false);
                          saveSceneDraft();
                        }}
                      >
                        <Icon name="download" size={14} />
                        <span>
                          <strong>{sceneSaving ? 'Сохранение…' : 'Сохранить проект'}</strong>
                          <small>На сервере, без оформления заказа</small>
                        </span>
                      </button>
                      <button
                        className="project-menu-item"
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProjectMenuOpen(false);
                          openDraftsModal();
                        }}
                      >
                        <Icon name="file" size={14} />
                        <span>
                          <strong>Загрузить проект</strong>
                          <small>Открыть один из сохранённых проектов</small>
                        </span>
                      </button>
                      <div className="project-menu-sep" role="separator" />
                      <button
                        className="project-menu-item"
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setProjectMenuOpen(false);
                          startNewProject();
                        }}
                      >
                        <Icon name="plus" size={14} />
                        <span>
                          <strong>Новый проект</strong>
                          <small>Начать с пустого помещения</small>
                        </span>
                      </button>
                      <button
                        className="project-menu-item"
                        type="button"
                        role="menuitem"
                        disabled={shareBusy || sceneSaving || !room}
                        onClick={() => {
                          setProjectMenuOpen(false);
                          handleShareScene();
                        }}
                      >
                        <Icon name="share" size={14} />
                        <span>
                          <strong>Ссылка на проект</strong>
                          <small>Получить ссылку на 3D-просмотр</small>
                        </span>
                      </button>
                    </div>
                  )}
                </div>
                <button
                  className="button button-ghost button-small"
                  type="button"
                  onClick={startRoomEditing}
                  title="Редактировать план помещения на 2D-плане"
                >
                  <Icon name="edit" size={14} /> План помещения
                </button>
              </div>
            )}
            {room && (
              <div className="project-meta-row">
                <span className="meta-chip"><b>{room.widthCm} × {room.depthCm}</b> см</span>
                <span className="meta-chip"><b>{roomArea.toFixed(2)}</b> м²</span>
                <span className="meta-chip"><b>{items.length}</b> предм.</span>
                <span className={`meta-chip ${warningList.length ? 'warn' : 'ok'}`}>
                  <Icon name={warningList.length ? 'alert' : 'check'} size={12} />
                  {warningList.length ? `${warningList.length} конфликт(ов)` : 'Без конфликтов'}
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="actions hero-view-actions">
          <div className="segmented compact">
            {[
              ['split', '2D + 3D'],
              ['2d', '2D'],
              ['3d', '3D'],
            ].map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={viewMode === value ? 'seg active' : 'seg'}
                onClick={() => setViewMode(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {roomEditing ? (
            <>
              <button
                className="button"
                type="button"
                disabled={!roomDraft || Boolean(roomDraftError)}
                onClick={commitRoomEditing}
              >
                <Icon name="check" size={14} /> Сохранить помещение
              </button>
              <button className="button button-ghost button-small" type="button" onClick={cancelRoomEditing}>
                Отмена
              </button>
            </>
          ) : (
            <button className="button hero-checkout" type="button" onClick={goCheckout}>
              Оформить · {formatMoney(totalKopecks)}
            </button>
          )}
        </div>
      </div>

      {notice && <div className="alert alert-ok">{notice}</div>}
      {error && <div className="alert alert-error">{error}</div>}

      <div className="planner-layout">
        <div className="catalog-shell">
          <aside className="catalog-panel card">
            <div className="panel-head">
              <div>
                <p className="eyebrow">Каталог</p>
                <h2>Разделы</h2>
              </div>
              <span className="badge">{products.length}</span>
            </div>
            <div className="catalog-tree">
              {catalogLoading && <p className="muted small">Загружаем каталог…</p>}
              {!catalogLoading && flatSections.length === 0 && (
                <p className="muted small">Разделов пока нет.</p>
              )}
              {flatSections.map((section) => {
                const hasChildren = sectionTreeMeta.hasChildren.has(section.id);
                const collapsed = collapsedSections.has(section.id);
                const hidden = isSectionHidden(section);
                return (
                  <div
                    key={section.id}
                    className={`tree-row catalog-tree-row ${sectionId === section.id ? 'active' : ''} ${hidden ? 'collapsed-hidden' : ''}`}
                    style={{ paddingLeft: `${8 + section.depth * 14}px` }}
                    data-section-id={section.id}
                    data-parent-id={section.parentId || ''}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        className="tree-toggle"
                        aria-label={collapsed ? `Раскрыть раздел ${section.name}` : `Свернуть раздел ${section.name}`}
                        aria-expanded={!collapsed}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleSectionCollapse(section.id);
                        }}
                      >
                        <Icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={12} />
                      </button>
                    ) : (
                      <span className="tree-toggle tree-toggle-empty" aria-hidden="true" />
                    )}
                    <button
                      type="button"
                      className="tree-name"
                      onClick={() => toggleSection(section)}
                      aria-haspopup="dialog"
                      aria-expanded={sectionId === section.id}
                    >
                      <span>{section.name}</span>
                      <small>{sectionProductCounts.get(section.id) ?? section.productCount}</small>
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="muted small catalog-hint">Выберите раздел — товары откроются рядом.</p>
          </aside>

          {activeSection && (
            <div
              className="card catalog-popover"
              ref={popoverRef}
              role="dialog"
              aria-labelledby="catalog-popover-title"
            >
              <div className="catalog-popover-head">
                <div>
                  <p className="eyebrow">Раздел каталога</p>
                  <h3 id="catalog-popover-title">{activeSection.name}</h3>
                </div>
                <button
                  type="button"
                  className="popover-close"
                  aria-label="Закрыть список товаров"
                  onClick={closeSection}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
              {activeSection.description && (
                <p className="muted small catalog-popover-sub">{activeSection.description}</p>
              )}
              <p className="muted small catalog-popover-sub">
                Товаров: {sectionProductCounts.get(activeSection.id) ?? 0}
              </p>
              <input
                className="search-input"
                placeholder="Поиск по названию или SKU"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <div className="catalog-list">
                {catalogLoading && <p className="muted small">Загружаем каталог…</p>}
                {!catalogLoading && visibleProducts.length === 0 && (
                  <p className="muted small">
                    {search.trim() ? 'Ничего не найдено.' : 'В этом разделе пока нет товаров.'}
                  </p>
                )}
                {visibleProducts.map((product) => (
                  <article className="catalog-card" key={product.publicId}>
                    <div className="catalog-thumb">
                      {product.imageUrl ? (
                        <img src={product.imageUrl} alt={product.name} />
                      ) : (
                        <Icon name="box" size={20} />
                      )}
                    </div>
                    <div className="catalog-card-body">
                      <strong>{product.name}</strong>
                      <small>
                        {formatCm(product.widthCm)} × {formatCm(product.depthCm)} ×{' '}
                        {formatCm(product.heightCm)}
                      </small>
                      <div className="catalog-card-foot">
                        <b>{product.priceKopecks > 0 ? formatMoney(product.priceKopecks) : 'Цена по запросу'}</b>
                        <button
                          className="button button-small"
                          type="button"
                          disabled={addingId === product.publicId}
                          onClick={() => handleAdd(product)}
                        >
                          {addingId === product.publicId ? (
                            <Icon name="refresh" size={14} />
                          ) : (
                            <Icon name="plus" size={14} />
                          )}
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="workspace">
          <div className={`view-stack mode-${viewMode}`}>
            <div className={`view-pane plan-pane${roomEditing ? ' is-editing' : ''}`}>
              <div className="view-label">
                <span>2D-план</span>
                {roomEditing && (
                  <span className="view-edit-badge">
                    <span className="live-dot" /> Редактирование помещения
                  </span>
                )}
              </div>
              {roomEditing && (
                <div className="room-edit-bar" role="group" aria-label="Параметры помещения">
                  <div className="room-edit-bar-fields">
                    <div className="segmented compact room-shape-toggle" role="group" aria-label="Форма помещения">
                      <button
                        type="button"
                        className={roomDraft?.shape === 'rect' ? 'seg active' : 'seg'}
                        onClick={() => updateRoomDraft({ shape: 'rect' })}
                      >
                        Прямоугольное
                      </button>
                      <button
                        type="button"
                        className={roomDraft?.shape === 'l' ? 'seg active' : 'seg'}
                        onClick={() => updateRoomDraft({ shape: 'l' })}
                      >
                        Г-образное
                      </button>
                    </div>
                    <label className="room-edit-field">
                      <span>Ширина, см</span>
                      <input
                        type="number"
                        min="50"
                        value={roomDraft?.widthCm ?? ''}
                        onChange={(event) => updateRoomDraft({ widthCm: event.target.value })}
                      />
                    </label>
                    <label className="room-edit-field">
                      <span>Глубина, см</span>
                      <input
                        type="number"
                        min="50"
                        value={roomDraft?.depthCm ?? ''}
                        onChange={(event) => updateRoomDraft({ depthCm: event.target.value })}
                      />
                    </label>
                    {roomDraft?.shape === 'l' && (
                      <>
                        <label className="room-edit-field">
                          <span>Выступ Ш, см</span>
                          <input
                            type="number"
                            min="40"
                            value={roomDraft?.legWidthCm ?? ''}
                            onChange={(event) => updateRoomDraft({ legWidthCm: event.target.value })}
                          />
                        </label>
                        <label className="room-edit-field">
                          <span>Выступ Г, см</span>
                          <input
                            type="number"
                            min="40"
                            value={roomDraft?.legDepthCm ?? ''}
                            onChange={(event) => updateRoomDraft({ legDepthCm: event.target.value })}
                          />
                        </label>
                      </>
                    )}
                    <label className="room-edit-field">
                      <span>Потолок, см</span>
                      <input
                        type="number"
                        min="150"
                        max="1000"
                        value={roomDraft?.ceilingHeightCm ?? ''}
                        onChange={(event) => updateRoomDraft({ ceilingHeightCm: event.target.value })}
                      />
                    </label>
                    <button
                      className="button button-small room-edit-add"
                      type="button"
                      onClick={addRoomColumnDraft}
                    >
                      <Icon name="plus" size={13} /> Колонна
                    </button>
                  </div>
                  {roomDraftError && <div className="room-edit-bar-error">{roomDraftError}</div>}
                  <p className="room-edit-bar-hint">
                    Тяните маркеры комнаты и колонн прямо на плане: колонны двигаются, вращаются и меняются в размере.
                  </p>
                </div>
              )}
              <Plan2D
                room={activeRoom || room}
                items={items}
                selectedIds={selectedIds}
                onSelect={select}
                onUpdateItem={(id, patch) => updateItem(id, patch, { recordHistory: false })}
                onCommitItems={commitItems}
                gridStep={5}
                roomEditing={roomEditing}
                selectedColumnId={selectedColumnId}
                onUpdateRoom={updateRoomDraft}
                onSelectColumn={setSelectedColumnId}
                onUpdateColumn={updateRoomColumnDraft}
              />
            </div>
            <div className="view-pane scene-pane">
              <div className="view-label">
                <span>3D-вид</span>
                {roomEditing && <span className="view-hint live"><span className="live-dot" /> в реальном времени</span>}
              </div>
              {rendering && (
                <div className="render-progress" role="status" aria-live="polite">
                  Рендер: {renderPct}%
                </div>
              )}
              <Suspense fallback={<div className="scene-placeholder">Загрузка 3D…</div>}>
                <Scene3D
                  ref={sceneRef}
                  room={activeRoom || room}
                  items={items}
                  selectedIds={selectedIds}
                  onSelect={select}
                  onTransformEnd={(id, patch, beforeItems) => {
                    updateItem(id, patch, { recordHistory: false });
                    commitItems(beforeItems);
                  }}
                  showWalls={showWalls}
                />
              </Suspense>
              {renderPreview && (
                <div
                  className="render-overlay"
                  onClick={() => setRenderPreview(null)}
                  role="dialog"
                  aria-modal="true"
                  aria-label="Рендер 3D-вида"
                >
                  <div className="render-card" onClick={(event) => event.stopPropagation()}>
                    <img src={renderPreview.dataUrl} alt="Рендер 3D-вида" />
                    <div className="render-card-foot">
                      <span className="muted small">
                        {renderPreview.width}×{renderPreview.height} · этот вид будет в PDF заказа
                      </span>
                      <div className="actions">
                        <a
                          className="button button-small"
                          href={renderPreview.dataUrl}
                          download="render-3d.jpg"
                        >
                          Скачать JPG
                        </a>
                        <button
                          className="button button-ghost button-small"
                          type="button"
                          onClick={() => setRenderPreview(null)}
                        >
                          Закрыть
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="plan-bar">
            <div className="actions">
              <button className="button button-ghost button-small" type="button" onClick={undo}>
                <Icon name="undo" size={13} /> Undo
              </button>
              <button className="button button-ghost button-small" type="button" onClick={redo}>
                <Icon name="redo" size={13} /> Redo
              </button>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => {
                  const state = usePlannerStore.getState();
                  clipboardRef.current = state.items
                    .filter((item) => state.selectedIds.includes(item.id))
                    .map((item) => ({
                      ...item,
                      selectedOptions: [...(item.selectedOptions || [])],
                    }));
                  setNotice(clipboardRef.current.length ? 'Скопировано' : 'Ничего не выбрано');
                }}
              >
                <Icon name="copy" size={13} /> Копировать
              </button>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => pasteItems(clipboardRef.current)}
              >
                <Icon name="paste" size={13} /> Вставить
              </button>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => sceneRef.current?.fitAll()}
              >
                <Icon name="maximize" size={13} /> Вписать 3D
              </button>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => sceneRef.current?.setView('front')}
              >
                Фронт
              </button>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => sceneRef.current?.setView('profile')}
              >
                Профиль
              </button>
              <button
                className="button button-ghost button-small"
                type="button"
                disabled={rendering}
                onClick={handleRender}
                title="Рендер с мягкими тенями и рассеянным светом — попадёт в PDF заказа"
              >
                <Icon name="camera" size={13} /> {rendering ? `Рендер… ${renderPct}%` : 'Рендер 3D'}
              </button>
              <div className="render-settings-wrap" ref={renderSettingsRef}>
                <button
                  className={`button button-ghost button-small${renderSettingsOpen ? ' active' : ''}`}
                  type="button"
                  aria-label="Настройки рендера: качество, проходы, мягкость теней, постобработка"
                  aria-expanded={renderSettingsOpen}
                  title={
                    localRender
                      ? 'Настройки рендера (личные, действуют в этом браузере)'
                      : 'Настройки рендера (по умолчанию администратора)'
                  }
                  onClick={openRenderSettings}
                >
                  <Icon name="settings" size={14} />
                </button>
                {renderSettingsOpen && (
                  <div
                    className="render-settings-overlay"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Настройки рендера 3D"
                    onClick={(event) => {
                      if (event.target === event.currentTarget) setRenderSettingsOpen(false);
                    }}
                  >
                    <div className="render-settings-modal">
                      <div className="render-settings-head">
                        <span className="render-settings-title">
                          <strong>Рендер 3D</strong>
                          {localRender && <span className="badge">личные</span>}
                        </span>
                        <button
                          className="popover-close"
                          type="button"
                          aria-label="Закрыть настройки рендера"
                          onClick={() => setRenderSettingsOpen(false)}
                        >
                          <Icon name="close" size={16} />
                        </button>
                      </div>
                    <div className="preset-chips">
                      {RENDER_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={`preset-chip${activePreset?.id === preset.id ? ' active' : ''}`}
                          onClick={() => applyLocalRender({ passes: preset.passes, bufferScale: preset.bufferScale })}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    <label className="render-settings-row">
                      <span>
                        Проходы <em>{effPasses}</em>
                      </span>
                      <input
                        type="range"
                        min="2"
                        max="16"
                        step="1"
                        value={effPasses}
                        onChange={(event) => applyLocalRender({ passes: Number(event.target.value) })}
                      />
                      <small>чистота рёбер и мягкость; больше — дольше</small>
                    </label>
                    <label className="render-settings-row">
                      <span>
                        Разрешение буфера <em>{Math.round(effScale * 100)}%</em>
                      </span>
                      <input
                        type="range"
                        min="40"
                        max="100"
                        step="5"
                        value={Math.round(effScale * 100)}
                        onChange={(event) => applyLocalRender({ bufferScale: Number(event.target.value) / 100 })}
                      />
                      <small>внутренний размер кадра; 100% — максимально детально</small>
                    </label>
                    <label className="render-settings-row">
                      <span>
                        Мягкость теней <em>×{effSoft.toFixed(1)}</em>
                      </span>
                      <input
                        type="range"
                        min="5"
                        max="20"
                        step="1"
                        value={Math.round(effSoft * 10)}
                        onChange={(event) => applyLocalRender({ lightSoftness: Number(event.target.value) / 10 })}
                      />
                      <small>ширина полутеней и свет в тенях; больше — мягче и светлее</small>
                    </label>
                    <label className="render-settings-row">
                      <span>
                        Постобработка <em>×{effPost.toFixed(1)}</em>
                      </span>
                      <input
                        type="range"
                        min="0"
                        max="20"
                        step="1"
                        value={Math.round(effPost * 10)}
                        onChange={(event) => applyLocalRender({ postIntensity: Number(event.target.value) / 10 })}
                      />
                      <small>контраст, свечение, виньетка; 0 — чистый кадр</small>
                    </label>
                    <div className="render-settings-foot">
                      <button
                        className="button button-ghost button-small"
                        type="button"
                        onClick={resetLocalRender}
                      >
                        Сбросить
                      </button>
                      <span className="muted small">личное, в этом браузере</span>
                    </div>
                  </div>
                  </div>
                )}
              </div>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => setShowWalls((value) => !value)}
              >
                <Icon name={showWalls ? 'eye-off' : 'eye'} size={13} />
                {showWalls ? 'Скрыть стены' : 'Показать стены'}
              </button>
            </div>
            <span className="muted small">
              Перетаскивайте предметы, колесо — зум. Delete — удалить.
            </span>
          </div>
          <div className={`warnings ${warningList.length ? 'has-warnings' : 'ok'}`}>
            {warningList.length === 0 ? (
              <span className="inline-flag"><Icon name="check" size={13} /> Конфликтов нет</span>
            ) : (
              warningList.slice(0, 6).map((warning) => (
                <button key={warning.id} type="button" onClick={() => select(warning.id)}>
                  <Icon name="alert" size={12} /> {warning.text}
                </button>
              ))
            )}
          </div>
        </div>

        <aside className={`inspector card${roomEditing ? ' inspector-editing' : ''}`}>
          {roomEditing ? (
            <>
              <div className="panel-head inspector-head">
                <div>
                  <p className="eyebrow">Редактирование</p>
                  <h2>Колонны</h2>
                </div>
                <span className="badge">{(roomDraft?.columns || []).length}</span>
              </div>
              <div className="inspector-body room-edit-body">
                <p className="muted small room-edit-hint">
                  Колонны двигаются, вращаются и меняются в размере прямо на 2D-плане — 3D-вид обновляется сразу.
                </p>
                <RoomScheme room={activeRoom || room} className="room-edit-scheme" />
                <div className="room-columns room-edit-columns">
                  <div className="room-columns-head">
                    <div>
                      <strong>Колонны на плане</strong>
                      <small className="muted">Выберите колонну, чтобы точно задать параметры</small>
                    </div>
                    <button
                      className="button button-ghost button-small"
                      type="button"
                      onClick={addRoomColumnDraft}
                    >
                      <Icon name="plus" size={13} /> Добавить
                    </button>
                  </div>
                  {(roomDraft?.columns || []).length === 0 && (
                    <p className="muted small">Колонн нет. Нажмите «Добавить» и перетащите колонну на плане.</p>
                  )}
                  {(roomDraft?.columns || []).map((column, index) => {
                    const selected = selectedColumnId === column.id;
                    return (
                      <article
                        key={column.id}
                        className={`edit-column-item${selected ? ' selected' : ''}`}
                      >
                        <div className="edit-column-head">
                          <button
                            type="button"
                            className="edit-column-main"
                            onClick={() => setSelectedColumnId(selected ? null : column.id)}
                          >
                            <span className="column-swatch" aria-hidden="true" />
                            <span>
                              <strong>Колонна {index + 1}</strong>
                              <small>
                                X {Math.round(Number(column.x) || 0)} · Z {Math.round(Number(column.z) || 0)} ·{' '}
                                {Math.round(Number(column.widthCm) || 0)} × {Math.round(Number(column.depthCm) || 0)} см
                                {Number(column.rotationDeg) ? ` · ${Math.round(Number(column.rotationDeg))}°` : ''}
                              </small>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="popover-close edit-column-remove"
                            aria-label={`Удалить колонну ${index + 1}`}
                            title="Удалить колонну"
                            onClick={() => removeRoomColumnDraft(column.id)}
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        </div>
                        {selected && (
                          <div className="column-row column-row-object">
                            <label>
                              X
                              <input
                                type="number"
                                value={column.x}
                                onChange={(event) => updateRoomColumnDraft(column.id, { x: event.target.value })}
                              />
                            </label>
                            <label>
                              Z
                              <input
                                type="number"
                                value={column.z}
                                onChange={(event) => updateRoomColumnDraft(column.id, { z: event.target.value })}
                              />
                            </label>
                            <label>
                              Ширина
                              <input
                                type="number"
                                min="5"
                                value={column.widthCm}
                                onChange={(event) => updateRoomColumnDraft(column.id, { widthCm: event.target.value })}
                              />
                            </label>
                            <label>
                              Глубина
                              <input
                                type="number"
                                min="5"
                                value={column.depthCm}
                                onChange={(event) => updateRoomColumnDraft(column.id, { depthCm: event.target.value })}
                              />
                            </label>
                            <label>
                              Угол, °
                              <input
                                type="number"
                                value={Math.round(Number(column.rotationDeg) || 0)}
                                onChange={(event) => updateRoomColumnDraft(column.id, { rotationDeg: event.target.value })}
                              />
                            </label>
                            <label>
                              Высота
                              <input
                                type="number"
                                min="1"
                                placeholder="потолок"
                                value={column.heightCm ?? ''}
                                onChange={(event) => updateRoomColumnDraft(column.id, {
                                  heightCm: event.target.value === '' ? undefined : event.target.value,
                                })}
                              />
                            </label>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <>
          <div className="panel-head inspector-head">
            <div>
              <p className="eyebrow">Инспектор</p>
              <h2>Объекты на плане</h2>
            </div>
            <span className="badge">{items.length}</span>
          </div>

          <div className="inspector-body">
            {items.length === 0 ? (
              <p className="muted small">
                Добавьте предмет из каталога или выберите его на 2D-плане. Shift — мультивыбор.
              </p>
            ) : (
              items.map((item) => {
                const expanded = selectedItem?.id === item.id;
                const selected = selectedIds.includes(item.id);
                const conflict = collisionInfo.has(item.id);
                const price =
                  itemUnitPrice(item.product, item.selectedOptions) * Number(item.quantity || 1);
                return (
                  <article
                    key={item.id}
                    ref={expanded ? activeInspectorRef : null}
                    className={`inspector-item ${expanded ? 'expanded' : ''} ${selected ? 'selected' : ''} ${conflict ? 'has-conflict' : ''}`}
                  >
                    <button
                      type="button"
                      className="inspector-item-head"
                      aria-expanded={expanded}
                      onClick={(event) => {
                        if (expanded && selectedIds.length === 1) select(null);
                        else select(item.id, event.shiftKey);
                      }}
                    >
                      <span className="inspector-item-chevron"><Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={12} /></span>
                      <span className="inspector-item-title">
                        <strong>{item.product?.name || 'Предмет'}</strong>
                        <small>
                          {formatCm(item.product?.widthCm)} × {formatCm(item.product?.depthCm)} ×{' '}
                          {formatCm(item.product?.heightCm)}
                          {item.locked ? <span className="inline-flag"><Icon name="lock" size={10} /></span> : ''}
                          {conflict ? <span className="inline-flag"><Icon name="alert" size={10} /> конфликт</span> : ''}
                        </small>
                      </span>
                      <span className="inspector-item-price">
                        {price > 0 ? formatMoney(price) : 'Цена по запросу'}
                        {Number(item.quantity) > 1 && <small>× {item.quantity}</small>}
                      </span>
                    </button>

                    {expanded && (
                      <div className="inspector-item-body form inspector-form">
                        {selectedIds.length > 1 && (
                          <p className="muted small">
                            Выбрано объектов: {selectedIds.length}. Свойства показаны для первого.
                          </p>
                        )}

                        <div className="grid2">
                          <label>
                            X, см
                            <input
                              type="number"
                              value={Math.round(selectedItem.x)}
                              onChange={(event) =>
                                updateSelected({ x: Number(event.target.value) })
                              }
                            />
                          </label>
                          <label>
                            Z, см
                            <input
                              type="number"
                              value={Math.round(selectedItem.z)}
                              onChange={(event) =>
                                updateSelected({ z: Number(event.target.value) })
                              }
                            />
                          </label>
                          <label>
                            Угол, °
                            <input
                              type="number"
                              value={Math.round(selectedItem.rotationDeg)}
                              onChange={(event) =>
                                updateSelected({
                                  rotationDeg: ((Number(event.target.value) % 360) + 360) % 360,
                                })
                              }
                            />
                          </label>
                          <label>
                            Количество
                            <input
                              type="number"
                              min="1"
                              max="99"
                              value={selectedItem.quantity}
                              onChange={(event) => setQuantity(selectedItem.id, event.target.value)}
                            />
                          </label>
                        </div>

                        <div className="actions">
                          <button
                            className="button button-ghost button-small"
                            type="button"
                            onClick={() => rotateSelected(-15)}
                          >
                            −15°
                          </button>
                          <button
                            className="button button-ghost button-small"
                            type="button"
                            onClick={() => rotateSelected(15)}
                          >
                            +15°
                          </button>
                          <button
                            className="button button-ghost button-small"
                            type="button"
                            onClick={() => rotateSelected(-90)}
                          >
                            −90°
                          </button>
                          <button
                            className="button button-ghost button-small"
                            type="button"
                            onClick={() => rotateSelected(90)}
                          >
                            +90°
                          </button>
                        </div>

                        {selectedProduct?.options?.map((option) => {
                          const current = selectedItem.selectedOptions?.find(
                            (entry) => Number(entry.propertyId) === Number(option.propertyId),
                          );
                          return (
                            <label key={option.propertyId}>
                              {option.propertyName}
                              <select
                                value={current?.paramId || ''}
                                onChange={(event) => {
                                  const next = (selectedItem.selectedOptions || []).filter(
                                    (entry) =>
                                      Number(entry.propertyId) !== Number(option.propertyId),
                                  );
                                  if (event.target.value) {
                                    next.push({
                                      propertyId: option.propertyId,
                                      paramId: Number(event.target.value),
                                    });
                                  }
                                  setItemOptions(selectedItem.id, next);
                                }}
                              >
                                <option value="">—</option>
                                {option.values.map((value) => (
                                  <option key={value.paramId} value={value.paramId}>
                                    {value.label}
                                    {value.priceDeltaKopecks
                                      ? ` (+${formatMoney(value.priceDeltaKopecks)})`
                                      : ''}
                                  </option>
                                ))}
                              </select>
                            </label>
                          );
                        })}

                        <div className="summary">
                          <span>
                            Габариты: {formatCm(selectedProduct?.widthCm)} ×{' '}
                            {formatCm(selectedProduct?.depthCm)} ×{' '}
                            {formatCm(selectedProduct?.heightCm)}
                          </span>
                          <strong>
                            {formatMoney(
                              itemUnitPrice(selectedProduct, selectedItem.selectedOptions) *
                                selectedItem.quantity,
                            )}
                          </strong>
                        </div>

                        <div className="actions">
                          <button
                            className="button button-ghost button-small"
                            type="button"
                            onClick={() => toggleLock(selectedItem.id)}
                          >
                            <Icon name={selectedItem.locked ? 'unlock' : 'lock'} size={13} />
                            {selectedItem.locked ? 'Разблокировать' : 'Заблокировать'}
                          </button>
                          <button
                            className="button button-ghost button-small"
                            type="button"
                            onClick={duplicateSelected}
                          >
                            <Icon name="duplicate" size={13} /> Дублировать
                          </button>
                          <button
                            className="button button-ghost button-small"
                            type="button"
                            onClick={pushSelectedToWall}
                          >
                            <Icon name="move-to-wall" size={13} /> К стене
                          </button>
                          {selectedIds.length > 1 && (
                            <button
                              className="button button-ghost button-small"
                              type="button"
                              onClick={() => alignSelected('centerX')}
                            >
                              Выровнять
                            </button>
                          )}
                          <button
                            className="button button-ghost button-small danger"
                            type="button"
                            onClick={removeSelected}
                          >
                            Удалить
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>

          <div className="totals-box inspector-footer">
            <span>Итого</span>
            <strong>{formatMoney(totalKopecks)}</strong>
          </div>
            </>
          )}
        </aside>
      </div>

      {roomEditorOpen && (
        <div className="modal-backdrop" onClick={() => room && setRoomEditorOpen(false)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <RoomEditor
              initial={room}
              title="Изменить помещение"
              onSave={applyRoom}
              onCancel={room ? () => setRoomEditorOpen(false) : null}
            />
          </div>
        </div>
      )}

      {shareOpen && (
        <div className="modal-backdrop" onClick={() => setShareOpen(false)}>
          <div className="modal-card narrow-card" onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <div>
                <p className="eyebrow">3D-сцена</p>
                <h2>Ссылка на сцену</h2>
              </div>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => setShareOpen(false)}
              >
                Закрыть
              </button>
            </div>
            <p className="muted small">
              Сцена сохранена в том виде, в котором она сейчас: помещение, мебель, опции и камера.
              Ссылка открывает её в режиме просмотра без редактирования.
            </p>
            <div className="share-link-row">
              <input readOnly value={shareUrl} aria-label="Ссылка на 3D-сцену" onFocus={(event) => event.target.select()} />
              <button className="button button-small" type="button" onClick={copyShareLink}>
                <Icon name="copy" size={13} /> Копировать
              </button>
            </div>
            <div className="actions">
              <a className="button button-ghost button-small" href={shareUrl} target="_blank" rel="noreferrer">
                Открыть сцену
              </a>
            </div>
          </div>
        </div>
      )}

      {draftsOpen && (
        <div className="modal-backdrop" onClick={() => setDraftsOpen(false)}>
          <div className="modal-card narrow-card drafts-modal" onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <div>
                <p className="eyebrow">Проекты</p>
                <h2>Сохранённые проекты</h2>
              </div>
              <button
                className="button button-ghost button-small"
                type="button"
                onClick={() => setDraftsOpen(false)}
              >
                Закрыть
              </button>
            </div>
            <p className="muted small">
              Проекты сохраняются отдельно от заказов: их можно открыть, передать по ссылке или удалить.
            </p>
            {draftsLoading && <p className="muted small">Загружаем проекты…</p>}
            {!draftsLoading && drafts.length === 0 && (
              <p className="muted small">Сохранённых проектов пока нет. Нажмите «Сохранить проект» в планировщике.</p>
            )}
            <div className="draft-list">
              {drafts.map((draft) => (
                <article className="draft-item" key={draft.publicId}>
                  <div className="draft-item-info">
                    <strong>{draft.title || 'Без названия'}</strong>
                    <small>
                      {new Date(draft.updatedAt || draft.createdAt).toLocaleString('ru-RU')} · предметов: {draft.itemsCount}
                    </small>
                  </div>
                  <div className="actions">
                    <button
                      className="button button-small"
                      type="button"
                      disabled={draftBusy}
                      onClick={() => openDraft(draft)}
                    >
                      Открыть
                    </button>
                    <button
                      className="button button-ghost button-small"
                      type="button"
                      onClick={() => shareDraft(draft)}
                    >
                      Ссылка
                    </button>
                    <button
                      className="button button-ghost button-small danger"
                      type="button"
                      disabled={draftBusy}
                      onClick={() => removeDraft(draft)}
                    >
                      Удалить
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
