import { useId, useMemo } from 'react';
import { buildRoomPolygon, polygonArea, polygonBounds, polygonPerimeter } from '@planner/shared';

export default function RoomScheme({ room, className = '' }) {
  const uid = useId().replace(/:/g, '');
  const polygon = useMemo(() => buildRoomPolygon(room || {}), [room]);
  const columns = room?.columns || [];
  const bounds = useMemo(() => polygonBounds(polygon), [polygon]);
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const depth = Math.max(1, bounds.maxZ - bounds.minZ);
  const padding = 26;
  const viewBox = `${bounds.minX - padding} ${bounds.minZ - padding} ${width + padding * 2} ${depth + padding * 2}`;
  const area = polygonArea(polygon) / 10000;
  const perimeter = polygonPerimeter(polygon) / 100;
  const columnsWidth = Math.max(1, Number(room?.widthCm) || width);
  const columnsDepth = Math.max(1, Number(room?.depthCm) || depth);

  return (
    <div className={`room-scheme ${className}`}>
      <svg
        className="room-scheme-svg"
        viewBox={viewBox}
        role="img"
        aria-label="Схема помещения"
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <pattern id={`room-scheme-grid-${uid}`} width="20" height="20" patternUnits="userSpaceOnUse">
            <path d="M 20 0 L 0 0 0 20" fill="none" stroke="var(--plan-grid-line)" strokeWidth="0.7" />
          </pattern>
          <pattern id={`room-scheme-hatch-${uid}`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="var(--plan-column-fill)" />
            <line x1="0" y1="0" x2="0" y2="5" stroke="var(--plan-column-stroke)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect
          x={bounds.minX - padding}
          y={bounds.minZ - padding}
          width={width + padding * 2}
          height={depth + padding * 2}
          fill="var(--plan-bg)"
        />
        <rect
          x={bounds.minX}
          y={bounds.minZ}
          width={columnsWidth}
          height={columnsDepth}
          fill={`url(#room-scheme-grid-${uid})`}
          pointerEvents="none"
        />
        <polygon
          points={polygon.map(([x, z]) => `${x},${z}`).join(' ')}
          fill="var(--plan-room-fill)"
          stroke="var(--plan-room-stroke)"
          strokeWidth="2.2"
          strokeLinejoin="round"
        />
        {columns.map((column, index) => {
          const columnWidth = Math.max(1, Number(column.widthCm) || 30);
          const columnDepth = Math.max(1, Number(column.depthCm) || 30);
          return (
            <g
              key={column.id || `scheme-column-${index}`}
              transform={`translate(${Number(column.x) || 0} ${Number(column.z) || 0}) rotate(${Number(column.rotationDeg) || 0})`}
            >
              <rect
                x={-columnWidth / 2}
                y={-columnDepth / 2}
                width={columnWidth}
                height={columnDepth}
                fill={`url(#room-scheme-hatch-${uid})`}
                stroke="var(--plan-column-stroke)"
                strokeWidth="1.1"
              />
            </g>
          );
        })}
        <g pointerEvents="none" fill="var(--plan-dim)" fontSize="10" fontWeight="600" textAnchor="middle">
          <line
            x1={bounds.minX}
            y1={bounds.minZ - 11}
            x2={bounds.maxX}
            y2={bounds.minZ - 11}
            stroke="var(--plan-dim-line)"
            strokeWidth="0.8"
          />
          <text x={(bounds.minX + bounds.maxX) / 2} y={bounds.minZ - 15}>
            {Math.round(columnsWidth)} см
          </text>
          <line
            x1={bounds.minX - 11}
            y1={bounds.minZ}
            x2={bounds.minX - 11}
            y2={bounds.maxZ}
            stroke="var(--plan-dim-line)"
            strokeWidth="0.8"
          />
          <text
            transform={`translate(${bounds.minX - 15} ${(bounds.minZ + bounds.maxZ) / 2}) rotate(-90)`}
          >
            {Math.round(columnsDepth)} см
          </text>
        </g>
      </svg>
      <div className="room-scheme-meta">
        <span>
          <strong>{area.toFixed(2)}</strong> м²
        </span>
        <span>
          <strong>{perimeter.toFixed(1)}</strong> м периметр
        </span>
        <span>
          <strong>{Math.round(Number(room?.ceilingHeightCm) || 270)}</strong> см потолок
        </span>
      </div>
    </div>
  );
}
