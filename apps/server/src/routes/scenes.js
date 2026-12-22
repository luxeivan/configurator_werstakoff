import { Router } from 'express';
import { parseBody } from '../utils/validate.js';
import { scenePayloadSchema, sceneUpdateSchema } from '../validation/orders.js';
import {
  createScene,
  deleteScene,
  getPublicScene,
  getSceneOwned,
  listScenes,
  updateScene,
} from '../services/scenes.js';
import { writeAudit } from '../services/audit.js';

export const scenesRouter = Router();

// Публичная read-only сцена по ссылке-токену.
scenesRouter.get('/share/:token', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ data: await getPublicScene(req.params.token) });
});

scenesRouter.get('/', async (req, res) => {
  res.json({ data: await listScenes(req) });
});

scenesRouter.post('/', async (req, res) => {
  const input = parseBody(scenePayloadSchema, req.body);
  const scene = await createScene(input, req);
  await writeAudit({
    actorUserId: req.session?.userId,
    action: 'scene.create',
    entityType: 'scene',
    entityId: scene.publicId,
    meta: { title: scene.title, items: scene.itemsCount },
    req,
  });
  res.status(201).json({ data: scene });
});

scenesRouter.get('/:id', async (req, res) => {
  res.json({ data: await getSceneOwned(req.params.id, req) });
});

scenesRouter.patch('/:id', async (req, res) => {
  const input = parseBody(sceneUpdateSchema, req.body);
  const scene = await updateScene(req.params.id, input, req);
  await writeAudit({
    actorUserId: req.session?.userId,
    action: 'scene.update',
    entityType: 'scene',
    entityId: scene.publicId,
    meta: { fields: Object.keys(input) },
    req,
  });
  res.json({ data: scene });
});

scenesRouter.delete('/:id', async (req, res) => {
  const result = await deleteScene(req.params.id, req);
  await writeAudit({
    actorUserId: req.session?.userId,
    action: 'scene.delete',
    entityType: 'scene',
    entityId: req.params.id,
    req,
  });
  res.json({ data: result });
});
