import { randomBytes } from 'node:crypto';
import { ulid } from 'ulid';
import { desc, eq } from 'drizzle-orm';
import { buildRoomPolygon } from '@planner/shared';
import { db } from '../db/client.js';
import { orderItems, scenes } from '../db/schema.js';
import { httpError } from '../utils/httpError.js';
import { buildOrderItems, hashGuestSession } from './orders.js';
import {
  buildScenePayload,
  normalizeRoom,
  sceneItemFromBuiltItem,
  sceneItemFromOrderItem,
} from './sceneSnapshot.js';

function decodeJson(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function sceneTitle(input, room) {
  const title = String(input || '').trim();
  if (title) return title.slice(0, 255);
  if (room?.widthCm && room?.depthCm) return `Помещение ${room.widthCm}×${room.depthCm} см`;
  return `Сцена ${new Date().toLocaleDateString('ru-RU')}`;
}

function shareToken() {
  return randomBytes(24).toString('hex');
}

async function buildSceneItems(inputItems) {
  const built = await buildOrderItems(inputItems || []);
  return built.map((item, index) => sceneItemFromBuiltItem(item, index));
}

function normalizeSceneRoom(inputRoom) {
  return normalizeRoom({
    ...inputRoom,
    polygon: buildRoomPolygon(inputRoom),
  });
}

function serializeScene(row) {
  const items = decodeJson(row.itemsJson, []);
  return {
    publicId: row.publicId,
    title: row.title,
    room: decodeJson(row.roomJson, {}),
    items,
    camera: decodeJson(row.cameraJson, null),
    renderSettings: decodeJson(row.renderSettingsJson, null),
    shareToken: row.shareToken,
    shareUrl: `/scene/${row.shareToken}`,
    orderId: row.orderId || null,
    itemsCount: Array.isArray(items) ? items.length : 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializeSummary(row) {
  const items = decodeJson(row.itemsJson, []);
  return {
    publicId: row.publicId,
    title: row.title,
    shareToken: row.shareToken,
    shareUrl: `/scene/${row.shareToken}`,
    orderId: row.orderId || null,
    room: decodeJson(row.roomJson, {}),
    itemsCount: Array.isArray(items) ? items.length : 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function ownerWhere(req) {
  if (req.session?.userId) return eq(scenes.userId, req.session.userId);
  return eq(scenes.customerSessionHash, hashGuestSession(req.session?.guestId));
}

function canAccessScene(row, req) {
  if (!row) return false;
  const role = req.session?.role;
  if (role === 'admin' || role === 'manager') return true;
  if (req.session?.userId && Number(row.userId) === Number(req.session.userId)) return true;
  if (row.customerSessionHash && req.session?.guestId) {
    return row.customerSessionHash === hashGuestSession(req.session.guestId);
  }
  return false;
}

async function loadSceneRow(publicId) {
  const rows = await db.select().from(scenes).where(eq(scenes.publicId, String(publicId))).limit(1);
  return rows[0] || null;
}

export async function createScene(input, req) {
  const room = normalizeSceneRoom(input.room);
  const items = await buildSceneItems(input.items);
  const payload = buildScenePayload({
    title: sceneTitle(input.title, room),
    room,
    items,
    camera: input.camera || null,
    renderSettings: input.renderSettings || null,
  });
  const [result] = await db.insert(scenes).values({
    publicId: ulid(),
    shareToken: shareToken(),
    title: payload.title,
    userId: req.session?.userId || null,
    customerSessionHash: req.session?.userId ? null : hashGuestSession(req.session?.guestId),
    roomJson: payload.room,
    itemsJson: payload.items,
    cameraJson: payload.camera,
    renderSettingsJson: payload.renderSettings,
    updatedAt: new Date(),
  });
  const rows = await db.select().from(scenes).where(eq(scenes.id, result.insertId)).limit(1);
  return serializeScene(rows[0]);
}

export async function updateScene(publicId, input, req) {
  const row = await loadSceneRow(publicId);
  if (!row) throw httpError(404, 'SCENE_NOT_FOUND', 'Сцена не найдена');
  if (!canAccessScene(row, req)) throw httpError(403, 'SCENE_FORBIDDEN', 'Нет доступа к сцене');
  const existing = serializeScene(row);
  const room = input.room ? normalizeSceneRoom(input.room) : existing.room;
  const items = input.items ? await buildSceneItems(input.items) : existing.items;
  const payload = buildScenePayload({
    title: input.title !== undefined ? sceneTitle(input.title, room) : existing.title,
    room,
    items,
    camera: 'camera' in input ? input.camera : existing.camera,
    renderSettings: 'renderSettings' in input ? input.renderSettings : existing.renderSettings,
  });
  await db.update(scenes).set({
    title: payload.title,
    roomJson: payload.room,
    itemsJson: payload.items,
    cameraJson: payload.camera,
    renderSettingsJson: payload.renderSettings,
    updatedAt: new Date(),
  }).where(eq(scenes.id, row.id));
  const fresh = await loadSceneRow(publicId);
  return serializeScene(fresh);
}

export async function listScenes(req) {
  const where = req.session?.role === 'admin' && req.query?.all === '1' ? undefined : ownerWhere(req);
  const query = db.select().from(scenes);
  const rows = await (where ? query.where(where) : query)
    .orderBy(desc(scenes.updatedAt), desc(scenes.id))
    .limit(100);
  return rows.map(serializeSummary);
}

export async function getSceneOwned(publicId, req) {
  const row = await loadSceneRow(publicId);
  if (!row) throw httpError(404, 'SCENE_NOT_FOUND', 'Сцена не найдена');
  if (!canAccessScene(row, req)) throw httpError(403, 'SCENE_FORBIDDEN', 'Нет доступа к сцене');
  return serializeScene(row);
}

export async function deleteScene(publicId, req) {
  const row = await loadSceneRow(publicId);
  if (!row) throw httpError(404, 'SCENE_NOT_FOUND', 'Сцена не найдена');
  if (!canAccessScene(row, req)) throw httpError(403, 'SCENE_FORBIDDEN', 'Нет доступа к сцене');
  await db.delete(scenes).where(eq(scenes.id, row.id));
  return { ok: true };
}

export async function getPublicScene(token) {
  const rows = await db
    .select()
    .from(scenes)
    .where(eq(scenes.shareToken, String(token)))
    .limit(1);
  const row = rows[0];
  if (!row) throw httpError(404, 'SCENE_NOT_FOUND', 'Сцена не найдена');
  const scene = serializeScene(row);
  return {
    publicId: scene.publicId,
    title: scene.title,
    room: scene.room,
    items: scene.items,
    camera: scene.camera,
    renderSettings: scene.renderSettings,
    shareToken: scene.shareToken,
    shareUrl: scene.shareUrl,
    createdAt: scene.createdAt,
    updatedAt: scene.updatedAt,
  };
}

/**
 * Создаёт (или возвращает существующую) публичную сцену для заказа.
 * Снимок берётся из orders.scene_json, поэтому не зависит от каталога.
 */
export async function createSceneFromOrder(orderRow) {
  const storedScene = decodeJson(orderRow.sceneJson, null);
  let items = storedScene?.items;
  if (!Array.isArray(items) || !items.length) {
    const rows = await db
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderRow.id))
      .orderBy(orderItems.sort, orderItems.id);
    items = rows.map((row, index) => sceneItemFromOrderItem(row, index));
  }
  const room = normalizeRoom(storedScene?.room || decodeJson(orderRow.roomJson, {}));
  const payload = buildScenePayload({
    title: `Заказ ${orderRow.number}`,
    room,
    items,
    camera: storedScene?.camera || null,
    renderSettings: storedScene?.renderSettings || null,
  });
  const existingRows = await db
    .select()
    .from(scenes)
    .where(eq(scenes.orderId, orderRow.id))
    .limit(1);
  if (existingRows[0]) {
    await db
      .update(scenes)
      .set({
        title: payload.title,
        roomJson: payload.room,
        itemsJson: payload.items,
        cameraJson: payload.camera,
        renderSettingsJson: payload.renderSettings,
        updatedAt: new Date(),
      })
      .where(eq(scenes.id, existingRows[0].id));
    const fresh = await db
      .select()
      .from(scenes)
      .where(eq(scenes.id, existingRows[0].id))
      .limit(1);
    return serializeScene(fresh[0]);
  }
  const [result] = await db.insert(scenes).values({
    publicId: ulid(),
    shareToken: shareToken(),
    title: payload.title,
    userId: orderRow.userId || null,
    customerSessionHash: orderRow.customerSessionHash || null,
    orderId: orderRow.id,
    roomJson: payload.room,
    itemsJson: payload.items,
    cameraJson: payload.camera,
    renderSettingsJson: payload.renderSettings,
    updatedAt: new Date(),
  });
  const rows = await db.select().from(scenes).where(eq(scenes.id, result.insertId)).limit(1);
  return serializeScene(rows[0]);
}
