/**
 * Преобразование заказа/сцены в единый снимок для 3D-просмотра.
 * Сцена хранится как самодостаточный JSON: комната, позиции, опции,
 * материалы и камера. Каталог для просмотра не читается.
 */

export function normalizeRoom(room = {}) {
  return {
    ...room,
    columns: Array.isArray(room.columns)
      ? room.columns
          .map((column, index) => ({
            id: column.id || `col-${index + 1}`,
            x: Number(column.x) || 0,
            z: Number(column.z) || 0,
            widthCm: Math.max(1, Number(column.widthCm) || 30),
            depthCm: Math.max(1, Number(column.depthCm) || 30),
            rotationDeg: Number(column.rotationDeg) || 0,
            heightCm: column.heightCm ? Number(column.heightCm) : undefined,
          }))
          .slice(0, 100)
      : [],
  };
}

export function sceneItemFromSnapshot(snapshot, placement = {}, quantity = 1, index = 0) {
  const product = {
    ...snapshot,
    section: snapshot.section || { name: snapshot.sectionName || '' },
    options: snapshot.productOptions || [],
    propertyValues: snapshot.propertyValues || [],
  };
  return {
    id: `scene-item-${index}`,
    product,
    x: Number(placement.x) || 0,
    z: Number(placement.z) || 0,
    rotationDeg: Number(placement.rotationDeg) || 0,
    elevationCm: Number(placement.elevationCm) || 0,
    quantity: Math.max(1, Number(quantity) || 1),
    selectedOptions: (snapshot.options || [])
      .filter((option) => option.propertyId && option.paramId)
      .map((option) => ({ propertyId: option.propertyId, paramId: option.paramId })),
    locked: false,
  };
}

export function sceneItemFromOrderItem(row, index = 0) {
  const snapshot = typeof row.productSnapshot === 'string'
    ? JSON.parse(row.productSnapshot)
    : row.productSnapshot || {};
  const placement = typeof row.placement === 'string'
    ? JSON.parse(row.placement)
    : row.placement || {};
  return sceneItemFromSnapshot(snapshot, placement, row.quantity, index);
}

export function sceneItemFromBuiltItem(item, index = 0) {
  return sceneItemFromSnapshot(item.productSnapshot, item.placement, item.quantity, index);
}

export function buildScenePayload({ title = '', room = {}, items = [], camera = null, renderSettings = null }) {
  return {
    version: 1,
    title: String(title || '').slice(0, 255),
    room: normalizeRoom(room),
    items: Array.isArray(items) ? items : [],
    camera: camera || null,
    renderSettings: renderSettings || null,
  };
}
