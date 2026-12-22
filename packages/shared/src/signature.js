/**
 * Подпись проекта (комната + расстановка) для проверки актуальности
 * сохранённого рендера 3D перед использованием в заказе/PDF.
 * Если комната или мебель изменились — рендер считается устаревшим.
 */
export function projectSignature(room, items) {
  const polygon = Array.isArray(room?.polygon) ? room.polygon : [];
  const roomSig = polygon
    .map((point) => (Array.isArray(point) ? point.map((v) => Math.round(Number(v) || 0)).join(',') : ''))
    .join('|');
  const columnsSig = (Array.isArray(room?.columns) ? room.columns : [])
    .map((column) =>
      `${Math.round(Number(column.x) || 0)},${Math.round(Number(column.z) || 0)},${Math.round(
        Number(column.widthCm) || 0,
      )},${Math.round(Number(column.depthCm) || 0)}`,
    )
    .sort()
    .join('|');
  const itemSig = (Array.isArray(items) ? items : [])
    .map((item) => {
      const product = item.product || {};
      const optionsSig = (item.selectedOptions || [])
        .map((option) => `${option.propertyId}:${option.paramId}`)
        .sort()
        .join(',');
      return `${product.publicId || product.id || ''}@${Math.round(Number(item.x) || 0)},${Math.round(
        Number(item.z) || 0,
      )},${Math.round(Number(item.rotationDeg) || 0)}:${Number(item.quantity) || 1}:${optionsSig}`;
    })
    .sort()
    .join(';');
  const base = `${roomSig}||${itemSig}`;
  return columnsSig ? `${base}||c:${columnsSig}` : base;
}
