import { describe, expect, it } from 'vitest';
import {
  buildScenePayload,
  normalizeRoom,
  sceneItemFromSnapshot,
} from './sceneSnapshot.js';

describe('scene snapshot', () => {
  it('нормализует колонны и сохраняет их в снимке комнаты', () => {
    const room = normalizeRoom({
      widthCm: 420,
      depthCm: 360,
      columns: [{ id: 'c1', x: '120', z: 80, widthCm: '40', depthCm: 40, rotationDeg: '45' }],
    });
    expect(room.columns).toEqual([
      { id: 'c1', x: 120, z: 80, widthCm: 40, depthCm: 40, rotationDeg: 45, heightCm: undefined },
    ]);
    const payload = buildScenePayload({ title: 'Тест', room, items: [] });
    expect(payload.room.columns).toHaveLength(1);
    expect(payload.version).toBe(1);
  });

  it('восстанавливает предмет сцены из снимка товара и выбранных опций', () => {
    const snapshot = {
      publicId: 'prd_1',
      name: 'Верстак',
      widthCm: 120,
      depthCm: 60,
      heightCm: 90,
      priceKopecks: 100000,
      options: [{ propertyId: 1, paramId: 2, label: 'RAL 7016' }],
      productOptions: [{ propertyId: 1, propertyName: 'Цвет', values: [{ paramId: 2 }] }],
      model: { url: '/media/public/model.glb' },
    };
    const item = sceneItemFromSnapshot(snapshot, { x: 10, z: 20, rotationDeg: 90 }, 2, 3);
    expect(item).toMatchObject({
      id: 'scene-item-3',
      x: 10,
      z: 20,
      rotationDeg: 90,
      quantity: 2,
      selectedOptions: [{ propertyId: 1, paramId: 2 }],
    });
    expect(item.product.section).toEqual({ name: '' });
    expect(item.product.options).toHaveLength(1);
  });
});
