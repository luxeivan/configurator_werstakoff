import { useMemo, useRef, useState } from 'react';
import {
  GEOMETRY_EPSILON,
  findItemCollisions,
  findPlacementConflict,
  findPlacementContact,
  findRoomCollision,
  findRotationContact,
  itemCollidesColumns,
  layoutLabelLines,
  normalizeAngle,
  pointInPolygon,
  polygonBounds,
  snapValue,
} from '@planner/shared';

function clampToRoom(x, z, item, polygon) {
  const bounds = polygonBounds(polygon);
  const angle = normalizeAngle(item.rotationDeg);
  const w = Number(item.product?.widthCm) || 0;
  const d = Number(item.product?.depthCm) || 0;
  const axisAligned = angle % 180 === 0;
  const halfW = (axisAligned ? w : d) / 2;
  const halfD = (axisAligned ? d : w) / 2;
  return {
    x: Math.min(Math.max(x, bounds.minX + halfW), bounds.maxX - halfW),
    z: Math.min(Math.max(z, bounds.minZ + halfD), bounds.maxZ - halfD),
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function columnHalfExtents(column) {
  const angle = ((Number(column?.rotationDeg) || 0) * Math.PI) / 180;
  const width = Math.max(1, Number(column?.widthCm) || 30);
  const depth = Math.max(1, Number(column?.depthCm) || 30);
  return {
    x: Math.abs((width / 2) * Math.cos(angle)) + Math.abs((depth / 2) * Math.sin(angle)),
    z: Math.abs((width / 2) * Math.sin(angle)) + Math.abs((depth / 2) * Math.cos(angle)),
  };
}

function columnFitsRoom(column, polygon) {
  if (!polygon?.length) return false;
  return !findRoomCollision(column, polygon, GEOMETRY_EPSILON);
}

export default function Plan2D({
  room,
  items,
  selectedIds,
  onSelect,
  onUpdateItem,
  onCommitItems,
  gridStep = 5,
  roomEditing = false,
  selectedColumnId = null,
  onUpdateRoom,
  onSelectColumn,
  onUpdateColumn,
}) {
  const svgRef = useRef(null);
  const dragRef = useRef(null);
  const rotateRef = useRef(null);
  const panRef = useRef(null);
  const roomDragRef = useRef(null);
  const columnDragRef = useRef(null);
  const columnResizeRef = useRef(null);
  const columnRotateRef = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, z: 0 });

  const editing = Boolean(roomEditing && onUpdateRoom);
  const polygon = room?.polygon || [];
  const columns = room?.columns || [];
  const bounds = useMemo(() => polygonBounds(polygon), [polygon]);
  const roomWidth = Math.max(1, bounds.maxX - bounds.minX);
  const roomDepth = Math.max(1, bounds.maxZ - bounds.minZ);
  const padding = 32;
  const visibleWidth = (roomWidth + padding * 2) / zoom;
  const visibleDepth = (roomDepth + padding * 2) / zoom;
  const viewBox = `${bounds.minX - padding / zoom + pan.x} ${bounds.minZ - padding / zoom + pan.z} ${visibleWidth} ${visibleDepth}`;

  const collisionIds = useMemo(() => {
    const ids = new Set();
    for (const item of items) {
      if (findRoomCollision(item, polygon) || itemCollidesColumns(item, columns)) ids.add(item.id);
    }
    for (const id of findItemCollisions(items, GEOMETRY_EPSILON, columns)) ids.add(id);
    return ids;
  }, [items, polygon, columns]);

  function worldPoint(event) {
    const svg = svgRef.current;
    if (!svg) return [0, 0];
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const local = point.matrixTransform(svg.getScreenCTM().inverse());
    return [local.x, local.y];
  }

  function startItemDrag(event, item) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    onSelect(item.id, event.shiftKey);
    if (item.locked) return;
    const [x, z] = worldPoint(event);
    dragRef.current = {
      id: item.id,
      item,
      start: [x, z],
      startX: item.x,
      startZ: item.z,
      before: items,
      moved: false,
      blocked: Boolean(findPlacementConflict(item, items, polygon, GEOMETRY_EPSILON, columns)),
      lastX: item.x,
      lastZ: item.z,
      pointerId: event.pointerId,
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function startRotate(event, item) {
    if (event.button !== 0 || item.locked) return;
    event.stopPropagation();
    event.preventDefault();
    const [x, z] = worldPoint(event);
    rotateRef.current = {
      id: item.id,
      item,
      center: [item.x, item.z],
      startPointerAngle: (Math.atan2(z - item.z, x - item.x) * 180) / Math.PI,
      startRotation: Number(item.rotationDeg) || 0,
      last: Number(item.rotationDeg) || 0,
      before: items,
      moved: false,
      blocked: Boolean(findPlacementConflict(item, items, polygon, GEOMETRY_EPSILON, columns)),
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function startRoomResize(event, axis) {
    if (event.button !== 0 || !editing) return;
    event.stopPropagation();
    event.preventDefault();
    roomDragRef.current = { axis, pointerId: event.pointerId };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function startColumnDrag(event, column) {
    if (event.button !== 0 || !editing) return;
    event.stopPropagation();
    event.preventDefault();
    onSelectColumn?.(column.id);
    const [x, z] = worldPoint(event);
    columnDragRef.current = {
      id: column.id,
      offsetX: x - (Number(column.x) || 0),
      offsetZ: z - (Number(column.z) || 0),
      pointerId: event.pointerId,
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function startColumnResize(event, column) {
    if (event.button !== 0 || !editing) return;
    event.stopPropagation();
    event.preventDefault();
    onSelectColumn?.(column.id);
    columnResizeRef.current = { id: column.id, pointerId: event.pointerId };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function startColumnRotate(event, column) {
    if (event.button !== 0 || !editing) return;
    event.stopPropagation();
    event.preventDefault();
    onSelectColumn?.(column.id);
    const [x, z] = worldPoint(event);
    const centerX = Number(column.x) || 0;
    const centerZ = Number(column.z) || 0;
    columnRotateRef.current = {
      id: column.id,
      center: [centerX, centerZ],
      startPointerAngle: (Math.atan2(z - centerZ, x - centerX) * 180) / Math.PI,
      startRotation: Number(column.rotationDeg) || 0,
      pointerId: event.pointerId,
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function startPan(event) {
    if (event.button !== 0 || dragRef.current) return;
    const svg = svgRef.current;
    const scaleX = svg ? visibleWidth / Math.max(1, svg.clientWidth) : 1;
    const scaleZ = svg ? visibleDepth / Math.max(1, svg.clientHeight) : 1;
    panRef.current = {
      startClient: [event.clientX, event.clientY],
      pan,
      scale: [scaleX, scaleZ],
      moved: false,
      pointerId: event.pointerId,
    };
    svgRef.current?.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event) {
    if (roomDragRef.current) {
      const drag = roomDragRef.current;
      const [x, z] = worldPoint(event);
      if (drag.axis === 'width') {
        const nextWidth = Math.max(80, Math.round(snapValue(x, gridStep)));
        const patch = { widthCm: nextWidth };
        if (room.shape === 'l') {
          const maxLeg = Math.max(40, nextWidth - 40);
          patch.legWidthCm = Math.min(Math.max(40, Number(room.legWidthCm) || 40), maxLeg);
        }
        onUpdateRoom?.(patch);
      } else if (drag.axis === 'depth') {
        const nextDepth = Math.max(80, Math.round(snapValue(z, gridStep)));
        const patch = { depthCm: nextDepth };
        if (room.shape === 'l') {
          const maxLeg = Math.max(40, nextDepth - 40);
          patch.legDepthCm = Math.min(Math.max(40, Number(room.legDepthCm) || 40), maxLeg);
        }
        onUpdateRoom?.(patch);
      } else if (drag.axis === 'notch' && room.shape === 'l') {
        const maxLegW = Math.max(40, roomWidth - 40);
        const maxLegD = Math.max(40, roomDepth - 40);
        onUpdateRoom?.({
          legWidthCm: clamp(Math.round(snapValue(x, gridStep)), 40, maxLegW),
          legDepthCm: clamp(Math.round(snapValue(z, gridStep)), 40, maxLegD),
        });
      }
      return;
    }
    if (columnDragRef.current) {
      const drag = columnDragRef.current;
      const column = columns.find((entry) => entry.id === drag.id);
      if (!column) return;
      const [px, pz] = worldPoint(event);
      const extents = columnHalfExtents(column);
      const nextX = clamp(
        snapValue(px - drag.offsetX, gridStep),
        bounds.minX + extents.x,
        bounds.maxX - extents.x,
      );
      const nextZ = clamp(
        snapValue(pz - drag.offsetZ, gridStep),
        bounds.minZ + extents.z,
        bounds.maxZ - extents.z,
      );
      const candidate = { ...column, x: nextX, z: nextZ };
      if (!pointInPolygon([nextX, nextZ], polygon) || !columnFitsRoom(candidate, polygon)) return;
      onUpdateColumn?.(column.id, { x: nextX, z: nextZ });
      return;
    }
    if (columnResizeRef.current) {
      const drag = columnResizeRef.current;
      const column = columns.find((entry) => entry.id === drag.id);
      if (!column) return;
      const [px, pz] = worldPoint(event);
      const centerX = Number(column.x) || 0;
      const centerZ = Number(column.z) || 0;
      const angle = ((Number(column.rotationDeg) || 0) * Math.PI) / 180;
      const dx = px - centerX;
      const dz = pz - centerZ;
      const localX = dx * Math.cos(angle) + dz * Math.sin(angle);
      const localZ = -dx * Math.sin(angle) + dz * Math.cos(angle);
      const maxWidth = Math.max(10, Math.round(roomWidth * 1.5));
      const maxDepth = Math.max(10, Math.round(roomDepth * 1.5));
      let width = clamp(Math.round(snapValue(localX * 2, gridStep)), 10, maxWidth);
      let depth = clamp(Math.round(snapValue(localZ * 2, gridStep)), 10, maxDepth);
      let candidate = { ...column, widthCm: width, depthCm: depth };
      if (!columnFitsRoom(candidate, polygon)) {
        let low = 0;
        let high = 1;
        for (let iteration = 0; iteration < 10; iteration += 1) {
          const middle = (low + high) / 2;
          const test = {
            ...column,
            widthCm: 10 + (width - 10) * middle,
            depthCm: 10 + (depth - 10) * middle,
          };
          if (columnFitsRoom(test, polygon)) low = middle;
          else high = middle;
        }
        width = Math.max(10, Math.round(10 + (width - 10) * low));
        depth = Math.max(10, Math.round(10 + (depth - 10) * low));
        candidate = { ...column, widthCm: width, depthCm: depth };
      }
      if (!columnFitsRoom(candidate, polygon)) return;
      onUpdateColumn?.(column.id, { widthCm: width, depthCm: depth });
      return;
    }
    if (columnRotateRef.current) {
      const rotate = columnRotateRef.current;
      const column = columns.find((entry) => entry.id === rotate.id);
      if (!column) return;
      const [px, pz] = worldPoint(event);
      const pointerAngle = (Math.atan2(pz - rotate.center[1], px - rotate.center[0]) * 180) / Math.PI;
      const raw = rotate.startRotation + (pointerAngle - rotate.startPointerAngle);
      const step = event.shiftKey ? 1 : 15;
      const nextDeg = normalizeAngle(Math.round(raw / step) * step);
      const candidate = { ...column, rotationDeg: nextDeg };
      if (!columnFitsRoom(candidate, polygon)) return;
      onUpdateColumn?.(column.id, { rotationDeg: nextDeg });
      return;
    }
    if (rotateRef.current) {
      const rotate = rotateRef.current;
      const [x, z] = worldPoint(event);
      const pointerAngle = (Math.atan2(z - rotate.center[1], x - rotate.center[0]) * 180) / Math.PI;
      const raw = rotate.startRotation + (pointerAngle - rotate.startPointerAngle);
      const step = event.shiftKey ? 1 : 15;
      const snapped = normalizeAngle(Math.round(raw / step) * step);
      const candidate = { ...rotate.item, rotationDeg: snapped };
      const conflict = findPlacementConflict(candidate, items, polygon, GEOMETRY_EPSILON, columns);
      let nextDeg = snapped;
      if (conflict && !rotate.blocked) {
        nextDeg = findRotationContact(rotate.last, snapped, rotate.item, items, polygon, columns);
      } else if (!conflict) {
        rotate.blocked = false;
      } else {
        rotate.blocked = true;
      }
      if (Math.abs(nextDeg - rotate.last) > 0.01) rotate.moved = true;
      rotate.last = nextDeg;
      onUpdateItem(rotate.id, { rotationDeg: nextDeg });
      return;
    }
    if (!dragRef.current && panRef.current) {
      const panState = panRef.current;
      const dx = (event.clientX - panState.startClient[0]) * panState.scale[0];
      const dz = (event.clientY - panState.startClient[1]) * panState.scale[1];
      if (Math.abs(dx) > 1 || Math.abs(dz) > 1) panState.moved = true;
      setPan({ x: panState.pan.x - dx, z: panState.pan.z - dz });
      return;
    }
    if (!dragRef.current) return;
    const drag = dragRef.current;
    const [x, z] = worldPoint(event);
    const dx = x - drag.start[0];
    const dz = z - drag.start[1];
    if (Math.abs(dx) > 0.4 || Math.abs(dz) > 0.4) drag.moved = true;
    const snapped = clampToRoom(
      snapValue(drag.startX + dx, gridStep),
      snapValue(drag.startZ + dz, gridStep),
      drag.item,
      polygon,
    );
    const candidate = { ...drag.item, x: snapped.x, z: snapped.z };
    const conflict = findPlacementConflict(candidate, items, polygon, GEOMETRY_EPSILON, columns);
    let nextX = snapped.x;
    let nextZ = snapped.z;
    if (conflict && !drag.blocked) {
      // Не откатываемся на 5 см назад, а подходим вплотную к препятствию.
      const contact = findPlacementContact(
        { x: drag.lastX, z: drag.lastZ },
        candidate,
        items,
        polygon,
        14,
        columns,
      );
      nextX = contact.x;
      nextZ = contact.z;
    } else if (!conflict) {
      drag.blocked = false;
    } else {
      drag.blocked = true;
    }
    drag.lastX = nextX;
    drag.lastZ = nextZ;
    onUpdateItem(drag.id, { x: nextX, z: nextZ });
  }

  function handlePointerUp() {
    roomDragRef.current = null;
    columnDragRef.current = null;
    columnResizeRef.current = null;
    columnRotateRef.current = null;
    const rotate = rotateRef.current;
    if (rotate) {
      if (rotate.moved) onCommitItems(rotate.before);
      rotateRef.current = null;
    }
    const drag = dragRef.current;
    if (drag) {
      if (drag.moved) onCommitItems(drag.before);
      dragRef.current = null;
    }
    panRef.current = null;
  }

  function handleWheel(event) {
    event.preventDefault();
    const next = Math.min(6, Math.max(0.35, zoom * (event.deltaY > 0 ? 0.9 : 1.1)));
    setZoom(next);
  }

  if (!room) return <div className="plan-empty">Сначала создайте помещение</div>;

  const widthHandleZ = room.shape === 'l' ? (Number(room.legDepthCm) || 0) / 2 : roomDepth / 2;
  const depthHandleX = room.shape === 'l' ? (Number(room.legWidthCm) || 0) / 2 : roomWidth / 2;
  const widthHandle = { x: bounds.maxX + 12, y: bounds.minZ + widthHandleZ };
  const depthHandle = { x: bounds.minX + depthHandleX, y: bounds.maxZ + 12 };

  return (
    <div className={`plan2d${editing ? ' plan-editing' : ''}`}>
      <div className="plan-tools">
        <button type="button" className="button button-ghost button-small" onClick={() => { setZoom(1); setPan({ x: 0, z: 0 }); }}>
          Вписать
        </button>
        <button type="button" className="button button-ghost button-small" onClick={() => setZoom((v) => Math.min(6, v * 1.2))}>+</button>
        <button type="button" className="button button-ghost button-small" onClick={() => setZoom((v) => Math.max(0.35, v / 1.2))}>−</button>
        <span className="badge">{Math.round(zoom * 100)}%</span>
      </div>
      <svg
        ref={svgRef}
        className="plan-svg"
        viewBox={viewBox}
        onWheel={handleWheel}
        onPointerDown={startPan}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        role="img"
        aria-label="План помещения"
      >
        <defs>
          <pattern id="plan-grid" width="10" height="10" patternUnits="userSpaceOnUse">
            <path d="M 10 0 L 0 0 0 10" fill="none" stroke="var(--plan-grid-line)" strokeWidth="0.12" />
          </pattern>
          <pattern id="plan-grid-major" width="50" height="50" patternUnits="userSpaceOnUse">
            <path d="M 50 0 L 0 0 0 50" fill="none" stroke="var(--plan-grid-major)" strokeWidth="0.18" />
          </pattern>
          <pattern id="plan-column-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="4" height="4" fill="var(--plan-column-fill)" />
            <line x1="0" y1="0" x2="0" y2="4" stroke="var(--plan-column-stroke)" strokeWidth="0.7" />
          </pattern>
        </defs>

        <rect
          x={bounds.minX - 1000}
          y={bounds.minZ - 1000}
          width={roomWidth + 2000}
          height={roomDepth + 2000}
          fill="var(--plan-bg)"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              onSelect(null);
              onSelectColumn?.(null);
            }
          }}
        />
        <rect
          x={bounds.minX}
          y={bounds.minZ}
          width={roomWidth}
          height={roomDepth}
          fill="url(#plan-grid)"
          pointerEvents="none"
        />
        <rect
          x={bounds.minX}
          y={bounds.minZ}
          width={roomWidth}
          height={roomDepth}
          fill="url(#plan-grid-major)"
          pointerEvents="none"
        />
        <polygon
          points={polygon.map(([x, z]) => `${x},${z}`).join(' ')}
          fill="var(--plan-room-fill)"
          stroke="var(--plan-room-stroke)"
          strokeWidth="1.2"
          strokeLinejoin="round"
          pointerEvents="none"
        />

        {items.map((item, itemIndex) => {
          const product = item.product || {};
          const width = Number(product.widthCm) || 0;
          const depth = Number(product.depthCm) || 0;
          const selected = selectedIds.includes(item.id);
          const collision = collisionIds.has(item.id);
          const labelMaxHeight = Math.max(1.2, depth - 1.5);
          const labelFontSize = Math.max(1.2, Math.min(6, labelMaxHeight / 1.2));
          const labelLineHeight = labelFontSize * 1.2;
          const labelLines = layoutLabelLines(product.name || 'Товар', {
            maxWidth: Math.max(4, width - 2),
            maxHeight: labelMaxHeight,
            fontSize: labelFontSize,
            lineHeight: labelLineHeight,
          });
          const labelStartY = -((labelLines.length - 1) * labelLineHeight) / 2;
          return (
            <g
              key={item.id}
              transform={`translate(${item.x} ${item.z}) rotate(${item.rotationDeg || 0})`}
              className="plan-item"
              onPointerDown={(event) => startItemDrag(event, item)}
              style={{ cursor: item.locked ? 'not-allowed' : 'grab' }}
            >
              <rect
                x={-width / 2}
                y={-depth / 2}
                width={width}
                height={depth}
                rx="1"
                fill={collision ? 'var(--plan-collision-fill)' : selected ? 'var(--plan-selected-fill)' : 'var(--plan-item-fill)'}
                stroke={collision ? 'var(--plan-collision-stroke)' : selected ? 'var(--plan-selected-stroke)' : 'var(--plan-item-stroke)'}
                strokeWidth={selected ? '0.9' : '0.55'}
              />
              <line x1={-width / 2} y1={depth / 2} x2={width / 2} y2={depth / 2} stroke="var(--plan-selected-stroke)" strokeWidth="0.5" opacity="0.5" />
              <clipPath id={`plan-label-clip-${itemIndex}`}>
                <rect x={-width / 2} y={-depth / 2} width={width} height={depth} />
              </clipPath>
              <text
                textAnchor="middle"
                dominantBaseline="middle"
                fontSize={labelFontSize}
                fill={collision ? 'var(--plan-collision-text)' : 'var(--plan-item-text)'}
                fontWeight="700"
                pointerEvents="none"
                clipPath={`url(#plan-label-clip-${itemIndex})`}
                style={{ userSelect: 'none' }}
              >
                {labelLines.map((line, index) => (
                  <tspan
                    key={`${item.id}-label-${index}`}
                    x="0"
                    y={labelStartY + index * labelLineHeight}
                  >
                    {line}
                  </tspan>
                ))}
              </text>
              <text textAnchor="middle" y={depth / 2 + 6.8} fontSize="4" fill="var(--plan-dim)" pointerEvents="none">
                {width} × {depth}
              </text>
              {item.locked && (
                <text textAnchor="middle" y={-depth / 2 - 4} fontSize="3.8" fill="#b45309" pointerEvents="none">
                  🔒
                </text>
              )}
              {selected && selectedIds.length === 1 && !item.locked && (
                <g
                  className="plan-rotate-handle"
                  onPointerDown={(event) => startRotate(event, item)}
                  style={{ cursor: 'grab' }}
                >
                  <title>Повернуть предмет (шаг 15°, Shift — 1°)</title>
                  <circle cx="0" cy={-depth / 2 - 16} r="14" fill="transparent" />
                  <line
                    x1="0"
                    y1={-depth / 2}
                    x2="0"
                    y2={-depth / 2 - 16}
                    stroke="var(--brand)"
                    strokeWidth="1.4"
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                  <circle
                    className="rotate-knob"
                    cx="0"
                    cy={-depth / 2 - 16}
                    r="7.2"
                    fill="var(--plan-handle-fill)"
                    stroke="var(--brand)"
                    strokeWidth="1.6"
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="none"
                  />
                  <g transform={`translate(0 ${-depth / 2 - 16}) scale(1.3)`} pointerEvents="none">
                    <path
                      className="rotate-icon"
                      d="M 2.4 -1.5 A 2.9 2.9 0 1 1 -2.2 -1.3"
                      fill="none"
                      stroke="var(--brand)"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                    <path
                      className="rotate-icon"
                      d="M -4.2 -2.6 L -2.2 -1.3 L -0.5 -2.4"
                      fill="none"
                      stroke="var(--brand)"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                </g>
              )}
            </g>
          );
        })}

        {columns.map((column, columnIndex) => {
          const width = Number(column.widthCm) || 30;
          const depth = Number(column.depthCm) || 30;
          const selected = editing && selectedColumnId === column.id;
          return (
            <g
              key={column.id || `column-${columnIndex}`}
              className={`plan-column${editing ? ' editable' : ''}${selected ? ' selected' : ''}`}
              transform={`translate(${Number(column.x) || 0} ${Number(column.z) || 0}) rotate(${Number(column.rotationDeg) || 0})`}
              pointerEvents={editing ? 'auto' : 'none'}
              onPointerDown={editing ? (event) => startColumnDrag(event, column) : undefined}
              style={editing ? { cursor: 'move' } : undefined}
            >
              <title>Колонна {width} × {depth} см{Number(column.rotationDeg) ? ` · ${Math.round(Number(column.rotationDeg))}°` : ''}</title>
              <rect
                x={-width / 2}
                y={-depth / 2}
                width={width}
                height={depth}
                fill="url(#plan-column-hatch)"
                stroke={selected ? 'var(--brand)' : 'var(--plan-column-stroke)'}
                strokeWidth={selected ? '1.1' : '0.7'}
              />
              {width >= 18 && depth >= 12 && (
                <text
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={Math.min(5, Math.max(2.8, Math.min(width, depth) * 0.3))}
                  fill="var(--plan-column-stroke)"
                  fontWeight="700"
                  pointerEvents="none"
                >
                  Колонна
                </text>
              )}
              {selected && (
                <>
                  <rect
                    x={-width / 2 - 1.4}
                    y={-depth / 2 - 1.4}
                    width={width + 2.8}
                    height={depth + 2.8}
                    fill="none"
                    stroke="var(--brand)"
                    strokeWidth="0.55"
                    strokeDasharray="2.4 1.6"
                    pointerEvents="none"
                  />
                  <g
                    className="plan-column-resize"
                    transform={`translate(${width / 2} ${depth / 2})`}
                    onPointerDown={(event) => startColumnResize(event, column)}
                    style={{ cursor: 'nwse-resize' }}
                  >
                    <title>Изменить размер колонны</title>
                    <circle r="11" fill="transparent" />
                    <rect
                      x="-4.4"
                      y="-4.4"
                      width="8.8"
                      height="8.8"
                      rx="2.1"
                      fill="var(--brand)"
                      stroke="var(--plan-handle-fill)"
                      strokeWidth="0.9"
                    />
                    <path
                      d="M -1.8 1.8 L 1.8 -1.8 M 0.3 -1.8 H 1.8 V 0.3 M -0.3 1.8 H -1.8 V 0.3"
                      fill="none"
                      stroke="#fff"
                      strokeWidth="0.95"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      pointerEvents="none"
                    />
                  </g>
                  <g
                    className="plan-rotate-handle plan-column-rotate"
                    transform={`translate(0 ${-depth / 2 - 16})`}
                    onPointerDown={(event) => startColumnRotate(event, column)}
                    style={{ cursor: 'grab' }}
                  >
                    <title>Повернуть колонну (шаг 15°, Shift — 1°)</title>
                    <circle r="14" fill="transparent" />
                    <line
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="16"
                      stroke="var(--brand)"
                      strokeWidth="1.4"
                      vectorEffect="non-scaling-stroke"
                      pointerEvents="none"
                    />
                    <circle
                      className="rotate-knob"
                      r="7.2"
                      fill="var(--plan-handle-fill)"
                      stroke="var(--brand)"
                      strokeWidth="1.6"
                      vectorEffect="non-scaling-stroke"
                      pointerEvents="none"
                    />
                    <g transform="scale(1.3)" pointerEvents="none">
                      <path
                        className="rotate-icon"
                        d="M 2.4 -1.5 A 2.9 2.9 0 1 1 -2.2 -1.3"
                        fill="none"
                        stroke="var(--brand)"
                        strokeWidth="1.2"
                        strokeLinecap="round"
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        className="rotate-icon"
                        d="M -4.2 -2.6 L -2.2 -1.3 L -0.5 -2.4"
                        fill="none"
                        stroke="var(--brand)"
                        strokeWidth="1.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  </g>
                  {Number(column.rotationDeg) ? (
                    <text
                      textAnchor="middle"
                      y={depth / 2 + 6.4}
                      fontSize="3.6"
                      fill="var(--brand-text)"
                      fontWeight="700"
                      pointerEvents="none"
                    >
                      {Math.round(Number(column.rotationDeg))}°
                    </text>
                  ) : null}
                </>
              )}
            </g>
          );
        })}

        {editing && (
          <g className="plan-room-editor">
            <g
              className="plan-resize-handle"
              onPointerDown={(event) => startRoomResize(event, 'width')}
              style={{ cursor: 'ew-resize' }}
            >
              <title>Изменить ширину помещения</title>
              <line
                x1={bounds.maxX}
                y1={widthHandle.y}
                x2={widthHandle.x}
                y2={widthHandle.y}
                stroke="var(--brand)"
                strokeWidth="1.2"
                strokeDasharray="2 2"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
              <circle cx={widthHandle.x} cy={widthHandle.y} r="15" fill="transparent" />
              <circle
                className="resize-knob"
                cx={widthHandle.x}
                cy={widthHandle.y}
                r="7.4"
                fill="var(--plan-handle-fill)"
                stroke="var(--brand)"
                strokeWidth="1.6"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={`M ${widthHandle.x - 3.6} ${widthHandle.y} H ${widthHandle.x + 3.6} M ${widthHandle.x - 1.9} ${widthHandle.y - 1.9} L ${widthHandle.x - 3.6} ${widthHandle.y} L ${widthHandle.x - 1.9} ${widthHandle.y + 1.9} M ${widthHandle.x + 1.9} ${widthHandle.y - 1.9} L ${widthHandle.x + 3.6} ${widthHandle.y} L ${widthHandle.x + 1.9} ${widthHandle.y + 1.9}`}
                fill="none"
                stroke="var(--brand)"
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            </g>
            <g
              className="plan-resize-handle"
              onPointerDown={(event) => startRoomResize(event, 'depth')}
              style={{ cursor: 'ns-resize' }}
            >
              <title>Изменить глубину помещения</title>
              <line
                x1={depthHandle.x}
                y1={bounds.maxZ}
                x2={depthHandle.x}
                y2={depthHandle.y}
                stroke="var(--brand)"
                strokeWidth="1.2"
                strokeDasharray="2 2"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
              <circle cx={depthHandle.x} cy={depthHandle.y} r="15" fill="transparent" />
              <circle
                className="resize-knob"
                cx={depthHandle.x}
                cy={depthHandle.y}
                r="7.4"
                fill="var(--plan-handle-fill)"
                stroke="var(--brand)"
                strokeWidth="1.6"
                vectorEffect="non-scaling-stroke"
              />
              <path
                d={`M ${depthHandle.x} ${depthHandle.y - 3.6} V ${depthHandle.y + 3.6} M ${depthHandle.x - 1.9} ${depthHandle.y - 1.9} L ${depthHandle.x} ${depthHandle.y - 3.6} L ${depthHandle.x + 1.9} ${depthHandle.y - 1.9} M ${depthHandle.x - 1.9} ${depthHandle.y + 1.9} L ${depthHandle.x} ${depthHandle.y + 3.6} L ${depthHandle.x + 1.9} ${depthHandle.y + 1.9}`}
                fill="none"
                stroke="var(--brand)"
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                pointerEvents="none"
              />
            </g>
            {room.shape === 'l' && (
              <g
                className="plan-resize-handle plan-notch-handle"
                onPointerDown={(event) => startRoomResize(event, 'notch')}
                style={{ cursor: 'nwse-resize' }}
              >
                <title>Изменить выступ Г-образной комнаты</title>
                <circle
                  cx={Number(room.legWidthCm) || 0}
                  cy={Number(room.legDepthCm) || 0}
                  r="15"
                  fill="transparent"
                />
                <circle
                  className="resize-knob"
                  cx={Number(room.legWidthCm) || 0}
                  cy={Number(room.legDepthCm) || 0}
                  r="7.4"
                  fill="var(--brand)"
                  stroke="var(--plan-handle-fill)"
                  strokeWidth="1.6"
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={`M ${(Number(room.legWidthCm) || 0) - 2.9} ${(Number(room.legDepthCm) || 0) + 2.9} L ${(Number(room.legWidthCm) || 0) + 2.9} ${(Number(room.legDepthCm) || 0) - 2.9} M ${(Number(room.legWidthCm) || 0) + 0.6} ${(Number(room.legDepthCm) || 0) - 2.9} H ${(Number(room.legWidthCm) || 0) + 2.9} V ${(Number(room.legDepthCm) || 0) - 0.6} M ${(Number(room.legWidthCm) || 0) - 0.6} ${(Number(room.legDepthCm) || 0) + 2.9} H ${(Number(room.legWidthCm) || 0) - 2.9} V ${(Number(room.legDepthCm) || 0) + 0.6}`}
                  fill="none"
                  stroke="#fff"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              </g>
            )}
          </g>
        )}

        <g pointerEvents="none" fill="var(--plan-dim)" fontSize="3.5" fontWeight="600" textAnchor="middle">
          <line x1={bounds.minX} y1={bounds.minZ - 8} x2={bounds.maxX} y2={bounds.minZ - 8} stroke="var(--plan-dim-line)" strokeWidth="0.4" />
          <text x={(bounds.minX + bounds.maxX) / 2} y={bounds.minZ - 11}>{roomWidth} см</text>
          <line x1={bounds.minX - 8} y1={bounds.minZ} x2={bounds.minX - 8} y2={bounds.maxZ} stroke="var(--plan-dim-line)" strokeWidth="0.4" />
          <text transform={`translate(${bounds.minX - 12} ${(bounds.minZ + bounds.maxZ) / 2}) rotate(-90)`}>{roomDepth} см</text>
        </g>
      </svg>
      <div className="plan-legend">
        <span><i className="legend-dot room" /> помещение</span>
        <span><i className="legend-dot selected" /> выбрано</span>
        <span><i className="legend-dot collision" /> конфликт</span>
        {columns.length > 0 && <span><i className="legend-dot column" /> колонна</span>}
      </div>
    </div>
  );
}
