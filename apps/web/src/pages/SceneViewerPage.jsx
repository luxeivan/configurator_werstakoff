import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { formatCm, polygonArea } from '@planner/shared';
import { apiFetch } from '../lib/api.js';
import { usePlannerStore } from '../planner/usePlannerStore.js';
import Icon from '../components/Icon.jsx';

const Scene3D = lazy(() => import('../planner/Scene3D.jsx'));

export default function SceneViewerPage() {
  const { token } = useParams();
  const navigate = useNavigate();
  const loadProject = usePlannerStore((state) => state.loadProject);
  const setRemoteScene = usePlannerStore((state) => state.setRemoteScene);
  const [scene, setScene] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const viewerRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    apiFetch(`/api/scenes/share/${token}`)
      .then((data) => {
        if (!cancelled) setScene(data);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    if (!scene) return undefined;
    const timer = window.setTimeout(() => {
      if (scene.camera) viewerRef.current?.setCamera?.(scene.camera);
      else viewerRef.current?.fitAll?.();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [scene]);

  function openInPlanner() {
    if (!scene) return;
    loadProject(scene.room, scene.items || []);
    setRemoteScene(null, '');
    if (scene.camera) {
      try {
        sessionStorage.setItem('planner-camera', JSON.stringify(scene.camera));
      } catch {
        // ignore storage errors
      }
    }
    navigate('/');
  }

  const area = scene?.room?.polygon ? Math.round(polygonArea(scene.room.polygon)) : 0;

  return (
    <section className="scene-share-page">
      <div className="hero compact">
        <div>
          <p className="eyebrow">3D-сцена · просмотр по ссылке</p>
          <h1>{scene?.title || 'Сцена проекта'}</h1>
          {scene && (
            <p className="muted">
              Помещение {formatCm(scene.room?.widthCm)} × {formatCm(scene.room?.depthCm)} см
              {area ? ` · ${area} м²` : ''} · предметов: {scene.items?.length || 0}
            </p>
          )}
        </div>
        <div className="actions">
          {scene && (
            <button className="button button-small" type="button" onClick={openInPlanner}>
              Открыть в планировщике
            </button>
          )}
          <Link className="button button-ghost button-small" to="/">
            <Icon name="box" size={13} /> К планировщику
          </Link>
        </div>
      </div>

      {loading && (
        <div className="card scene-share-state">
          <p className="muted">Загружаем сцену…</p>
        </div>
      )}

      {error && (
        <div className="card scene-share-state">
          <h2>Сцена недоступна</h2>
          <p className="muted">{error || 'Ссылка устарела или сцена была удалена.'}</p>
          <Link className="button button-ghost button-small" to="/">
            В планировщик
          </Link>
        </div>
      )}

      {!loading && !error && scene && (
        <div className="card scene-share-viewer">
          <div className="scene-share-canvas">
            <Suspense fallback={<div className="scene-placeholder">Загрузка 3D…</div>}>
              <Scene3D
                ref={viewerRef}
                room={scene.room}
                items={scene.items || []}
                selectedIds={[]}
                showWalls
              />
            </Suspense>
          </div>
          <div className="scene-share-foot">
            <span className="muted small">
              Камера и расстановка сохранены на момент создания ссылки. Вращайте сцену мышью или
              одним пальцем, масштабируйте колесом или щипком.
            </span>
            <button
              className="button button-ghost button-small"
              type="button"
              onClick={() => viewerRef.current?.fitAll?.()}
            >
              Вписать всё
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
