import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ORDER_STATUS_LABELS, formatMoney } from '@planner/shared';
import { apiFetch } from '../lib/api.js';
import { usePlannerStore } from '../planner/usePlannerStore.js';
import Icon from '../components/Icon.jsx';

const Scene3D = lazy(() => import('../planner/Scene3D.jsx'));

function resolveOrderScene(order) {
  if (order?.scene?.items?.length) return order.scene;
  const items = (order?.items || []).map((item, index) => {
    const snapshot = item.snapshot || {};
    return {
      id: `order-item-${index}`,
      product: {
        ...snapshot,
        section: snapshot.section || { name: snapshot.sectionName || '' },
        options: snapshot.productOptions || [],
        propertyValues: snapshot.propertyValues || [],
      },
      x: Number(item.placement?.x) || 0,
      z: Number(item.placement?.z) || 0,
      rotationDeg: Number(item.placement?.rotationDeg) || 0,
      elevationCm: Number(item.placement?.elevationCm) || 0,
      quantity: Number(item.quantity) || 1,
      selectedOptions: (snapshot.options || []).map((option) => ({
        propertyId: option.propertyId,
        paramId: option.paramId,
      })),
      locked: false,
    };
  });
  return { room: order?.room || null, items, camera: null };
}

export default function OrdersPage() {
  const navigate = useNavigate();
  const loadProject = usePlannerStore((state) => state.loadProject);
  const setRemoteScene = usePlannerStore((state) => state.setRemoteScene);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [submitForm, setSubmitForm] = useState({ name: '', phone: '', email: '', consent: false });
  const [sceneOpen, setSceneOpen] = useState(false);
  const [sceneShareUrl, setSceneShareUrl] = useState('');
  const [sceneBusy, setSceneBusy] = useState(false);
  const sceneViewerRef = useRef(null);

  async function load() {
    setLoading(true);
    try {
      setOrders(await apiFetch('/api/orders'));
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (!sceneOpen || !selected) return undefined;
    const scene = resolveOrderScene(selected);
    const timer = window.setTimeout(() => {
      if (scene.camera) sceneViewerRef.current?.setCamera?.(scene.camera);
      else sceneViewerRef.current?.fitAll?.();
    }, 320);
    return () => window.clearTimeout(timer);
  }, [sceneOpen, selected]);

  async function open(order) {
    try {
      const detail = await apiFetch(`/api/orders/${order.publicId}`);
      setSelected(detail);
      setSceneShareUrl(detail.sceneShareUrl ? `${window.location.origin}${detail.sceneShareUrl}` : '');
      setSceneOpen(false);
      setSubmitForm({
        name: detail.customer?.name || '',
        phone: detail.customer?.phone || '',
        email: detail.customer?.email || '',
        consent: Boolean(detail.consentAt),
      });
    } catch (err) {
      setError(err.message);
    }
  }

  async function shareScene() {
    if (!selected) return;
    setSceneBusy(true);
    try {
      const data = await apiFetch(`/api/orders/${selected.publicId}/scene`, { method: 'POST' });
      setSceneShareUrl(`${window.location.origin}${data.shareUrl}`);
      try {
        await navigator.clipboard.writeText(`${window.location.origin}${data.shareUrl}`);
      } catch {
        // clipboard may be unavailable
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSceneBusy(false);
    }
  }

  function openInPlanner() {
    if (!selected) return;
    const scene = resolveOrderScene(selected);
    if (!scene.room) return;
    loadProject(scene.room, scene.items || []);
    setRemoteScene(null, '');
    if (scene.camera) {
      try {
        sessionStorage.setItem('planner-camera', JSON.stringify(scene.camera));
      } catch {
        // ignore storage issues
      }
    }
    navigate('/');
  }

  async function submitDraft() {
    if (!selected) return;
    setBusy(true);
    try {
      const updated = await apiFetch(`/api/orders/${selected.publicId}/submit`, {
        method: 'POST',
        body: { contacts: submitForm, version: selected.version },
      });
      setSelected(updated);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(order) {
    if (!window.confirm(`Удалить заказ ${order.number}?`)) return;
    setBusy(true);
    try {
      await apiFetch(`/api/orders/${order.publicId}`, { method: 'DELETE' });
      if (selected?.publicId === order.publicId) setSelected(null);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function clone(order) {
    setBusy(true);
    try {
      await apiFetch(`/api/orders/${order.publicId}/clone`, { method: 'POST' });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="orders-page">
      <div className="hero compact">
        <div>
          <p className="eyebrow">Шаг 4 из 4</p>
          <h1>Мои заказы</h1>
          <p className="muted">Заказы этой сессии. PDF, повторная отправка и копии доступны здесь.</p>
        </div>
        <Link className="button button-ghost button-small" to="/">Новый проект</Link>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {loading && <p className="muted">Загружаем заказы…</p>}
      {!loading && orders.length === 0 && (
        <div className="empty">
          Пока нет заказов. <Link to="/">Создайте первый проект</Link>.
        </div>
      )}

      <div className="orders-list">
        {orders.map((order) => (
          <article className="card order-card" key={order.publicId}>
            <div className="panel-head">
              <div>
                <p className="eyebrow">{new Date(order.createdAt).toLocaleString('ru-RU')}</p>
                <h2>{order.number}</h2>
              </div>
              <span className={`status ${order.status === 'submitted' || order.status === 'done' ? 'ok' : ''}`}>
                {ORDER_STATUS_LABELS[order.status] || order.status}
              </span>
            </div>
            <div className="summary">
              <span>{order.positions} поз. / {order.itemsCount} шт.</span>
              <span>{order.imagesCount} снимков</span>
              <strong>{formatMoney(order.totalKopecks)}</strong>
            </div>
            <div className="actions">
              <button className="button button-small" type="button" onClick={() => open(order)}>Открыть</button>
              {order.pdfReady && (
                <a className="button button-ghost button-small" href={`/api/orders/${order.publicId}/pdf`} target="_blank" rel="noreferrer">
                  PDF
                </a>
              )}
              <button className="button button-ghost button-small" type="button" disabled={busy} onClick={() => clone(order)}>
                Копия
              </button>
              <button className="button button-ghost button-small danger" type="button" disabled={busy} onClick={() => remove(order)}>
                Удалить
              </button>
            </div>
          </article>
        ))}
      </div>

      {selected && (
        <div className="modal-backdrop" onClick={() => setSelected(null)}>
          <div className="modal-card order-detail" onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <div>
                <p className="eyebrow">Заказ</p>
                <h2>{selected.number}</h2>
              </div>
              <button className="button button-ghost button-small" type="button" onClick={() => setSelected(null)}>Закрыть</button>
            </div>

            <div className="summary">
              <span>Статус: {ORDER_STATUS_LABELS[selected.status] || selected.status}</span>
              <span>Позиций: {selected.items.length}</span>
              <strong>{formatMoney(selected.totalKopecks)}</strong>
            </div>

            <div className="order-lines">
              {selected.items.map((item) => (
                <div className="order-line" key={item.id}>
                  <div>
                    <strong>{item.snapshot.name}</strong>
                    <small>
                      {item.quantity} × {formatMoney(item.unitPriceKopecks)}
                      {item.snapshot.options?.length ? ` · ${item.snapshot.options.map((o) => o.label).join(', ')}` : ''}
                    </small>
                  </div>
                  <b>{formatMoney(item.totalKopecks)}</b>
                </div>
              ))}
            </div>

            {selected.images?.length > 0 && (
              <div className="order-thumbs">
                {selected.images.map((image) => (
                  <a key={image.kind} href={image.url} target="_blank" rel="noreferrer">
                    <img src={image.url} alt={image.kind} />
                  </a>
                ))}
              </div>
            )}

            <div className="actions">
              {selected.pdfReady && (
                <a className="button" href={selected.pdfUrl} target="_blank" rel="noreferrer">Скачать PDF</a>
              )}
              <button className="button" type="button" onClick={() => setSceneOpen(true)}>
                <Icon name="box" size={14} /> 3D-сцена
              </button>
              <button className="button button-ghost" type="button" disabled={sceneBusy} onClick={shareScene}>
                <Icon name="share" size={13} /> {sceneBusy ? 'Сохраняем…' : 'Поделиться 3D'}
              </button>
              <button className="button button-ghost" type="button" onClick={openInPlanner}>
                Открыть в планировщике
              </button>
              {['draft', 'saved'].includes(selected.status) && (
                <button className="button" type="button" disabled={busy} onClick={submitDraft}>Отправить заказ</button>
              )}
            </div>

            {sceneShareUrl && (
              <div className="share-link-row order-share-row">
                <input readOnly value={sceneShareUrl} aria-label="Ссылка на 3D-сцену заказа" onFocus={(event) => event.target.select()} />
                <button
                  className="button button-small"
                  type="button"
                  onClick={async () => {
                    try { await navigator.clipboard.writeText(sceneShareUrl); } catch { /* ignore */ }
                  }}
                >
                  <Icon name="copy" size={13} /> Копировать
                </button>
              </div>
            )}

            {['draft', 'saved'].includes(selected.status) && (
              <div className="form submit-draft-form">
                <div className="grid2">
                  <label>Имя<input value={submitForm.name} onChange={(event) => setSubmitForm({ ...submitForm, name: event.target.value })} /></label>
                  <label>Телефон<input value={submitForm.phone} onChange={(event) => setSubmitForm({ ...submitForm, phone: event.target.value })} /></label>
                  <label>E-mail<input type="email" value={submitForm.email} onChange={(event) => setSubmitForm({ ...submitForm, email: event.target.value })} /></label>
                  <label className="checkbox-label">
                    <input type="checkbox" checked={submitForm.consent} onChange={(event) => setSubmitForm({ ...submitForm, consent: event.target.checked })} />
                    Согласие
                  </label>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {sceneOpen && selected && (
        <div className="modal-backdrop scene-viewer-backdrop" onClick={() => setSceneOpen(false)}>
          <div className="modal-card scene-viewer-card" onClick={(event) => event.stopPropagation()}>
            <div className="panel-head">
              <div>
                <p className="eyebrow">3D-сцена заказа</p>
                <h2>{selected.number}</h2>
              </div>
              <div className="actions">
                <button
                  className="button button-ghost button-small"
                  type="button"
                  onClick={() => sceneViewerRef.current?.fitAll?.()}
                >
                  Вписать
                </button>
                <button
                  className="button button-ghost button-small"
                  type="button"
                  onClick={() => setSceneOpen(false)}
                >
                  Закрыть
                </button>
              </div>
            </div>
            <div className="order-scene-canvas">
              <Suspense fallback={<div className="scene-placeholder">Загрузка 3D…</div>}>
                <Scene3D
                  ref={sceneViewerRef}
                  room={resolveOrderScene(selected).room}
                  items={resolveOrderScene(selected).items}
                  selectedIds={[]}
                  showWalls
                />
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
