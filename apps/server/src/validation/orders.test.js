import { describe, expect, it } from 'vitest';
import { scenePayloadSchema } from './orders.js';

const room = {
  shape: 'rect',
  widthCm: 420,
  depthCm: 360,
  ceilingHeightCm: 270,
};

describe('scenePayloadSchema', () => {
  it('позволяет сохранить проект только с помещением, без предметов', () => {
    const parsed = scenePayloadSchema.parse({ room, items: [] });
    expect(parsed.items).toEqual([]);
    expect(parsed.room.widthCm).toBe(420);
  });

  it('подставляет пустой список предметов, если он не передан', () => {
    const parsed = scenePayloadSchema.parse({ room });
    expect(parsed.items).toEqual([]);
  });
});
