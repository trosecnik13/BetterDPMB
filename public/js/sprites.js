import { TYPE_CONFIG } from './constants.js';

export function createDirectionArrowSprite(vehicleType, isSelected) {
  const size = 84;
  const cx = size / 2;
  const cy = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  const color = (TYPE_CONFIG[vehicleType] || TYPE_CONFIG.bus).color;

  if (isSelected) {
    ctx.beginPath();
    ctx.arc(cx, cy, 34, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(250, 204, 21, 0.32)';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#facc15';
    ctx.stroke();
  }

  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.55)';
  ctx.shadowBlur = 5;
  ctx.beginPath();
  ctx.moveTo(cx, 5);
  ctx.lineTo(cx + 11, 26);
  ctx.lineTo(cx, 21);
  ctx.lineTo(cx - 11, 26);
  ctx.closePath();
  ctx.fillStyle = isSelected ? '#facc15' : color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.restore();

  return ctx.getImageData(0, 0, size, size);
}

export function createDisruptionSprite(category) {
  const size = 64;
  const cx = size / 2;
  const cy = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.55)';
  ctx.shadowBlur = 6;
  ctx.beginPath();
  ctx.moveTo(cx, 8);
  ctx.lineTo(cx + 23, 52);
  ctx.lineTo(cx - 23, 52);
  ctx.closePath();
  ctx.fillStyle = category === 'emergency' ? '#dc2626' : '#f59e0b';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 26px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('!', cx, 36);
  return ctx.getImageData(0, 0, size, size);
}

function drawOctagonPath(ctx, cx, cy, rx, ry, cut) {
  ctx.beginPath();
  ctx.moveTo(cx - rx + cut, cy - ry);
  ctx.lineTo(cx + rx - cut, cy - ry);
  ctx.lineTo(cx + rx, cy - ry + cut);
  ctx.lineTo(cx + rx, cy + ry - cut);
  ctx.lineTo(cx + rx - cut, cy + ry);
  ctx.lineTo(cx - rx + cut, cy + ry);
  ctx.lineTo(cx - rx, cy + ry - cut);
  ctx.lineTo(cx - rx, cy - ry + cut);
  ctx.closePath();
}

/**
 * Generates and caches clean line badge sprites (bounded by theme × line × selected).
 * Per-vehicle model/ev.č. labels are rendered via native MapLibre text-field layer,
 * preventing duplicate ev.č. collisions and GPU atlas memory leaks!
 */
export function ensureBadgeSprite(map, registeredIcons, mapReady, activeTheme, v, isSelected) {
  const safeLine = String(v.lineName || '?').slice(0, 5);
  const bgColor = v.routeColor || (TYPE_CONFIG[v.vehicleType] || TYPE_CONFIG.bus).color;
  const iconId = `badge-${activeTheme}-${v.vehicleType}-${safeLine}-${bgColor}-${isSelected ? '1' : '0'}`;

  if (registeredIcons.has(iconId) || !mapReady || !map) return iconId;

  const width = 66;
  const height = 66;
  const cx = width / 2;
  const cy = height / 2;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (activeTheme === 'dispatch') {
    const rx = safeLine.length >= 3 ? 21 : 17;
    const ry = 14;
    ctx.save();
    ctx.shadowColor = isSelected ? '#facc15' : '#00f0ff';
    ctx.shadowBlur = isSelected ? 10 : 6;
    drawOctagonPath(ctx, cx, cy, rx, ry, 5);
    ctx.fillStyle = '#040914';
    ctx.fill();
    ctx.restore();

    drawOctagonPath(ctx, cx, cy, rx - 1.5, ry - 1.5, 4);
    ctx.fillStyle = bgColor;
    ctx.fill();
    drawOctagonPath(ctx, cx, cy, rx, ry, 5);
    ctx.lineWidth = isSelected ? 2.6 : 1.8;
    ctx.strokeStyle = isSelected ? '#facc15' : '#00f0ff';
    ctx.stroke();
  } else if (activeTheme === 'retro') {
    const bw = safeLine.length >= 3 ? 40 : 32;
    const bh = 28;
    ctx.fillStyle = '#111111';
    ctx.fillRect(cx - bw / 2 + 3.5, cy - bh / 2 + 3.5, bw, bh);
    ctx.fillStyle = bgColor;
    ctx.fillRect(cx - bw / 2, cy - bh / 2, bw, bh);
    ctx.lineWidth = isSelected ? 3.5 : 2.5;
    ctx.strokeStyle = isSelected ? '#fde047' : '#111111';
    ctx.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
  } else if (activeTheme === 'emerald') {
    const r = isSelected ? 19 : 16;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4.5, 0, Math.PI * 2);
    ctx.fillStyle = isSelected ? 'rgba(250, 204, 21, 0.32)' : 'rgba(16, 185, 129, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = bgColor;
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = isSelected ? '#facc15' : '#ffffff';
    ctx.stroke();
  } else {
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.55)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;

    if (v.vehicleType === 'tram') {
      const bw = safeLine.length >= 3 ? 42 : 34;
      const bh = 28;
      ctx.beginPath();
      ctx.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, 7);
      ctx.fillStyle = bgColor;
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.roundRect(cx - bw / 2, cy - bh / 2, bw, bh, 7);
      ctx.lineWidth = isSelected ? 3.2 : 2.2;
      ctx.strokeStyle = isSelected ? '#facc15' : '#ffffff';
      ctx.stroke();
    } else {
      const r = isSelected ? 19 : 16;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = bgColor;
      ctx.fill();
      ctx.restore();

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.lineWidth = isSelected ? 3 : 2;
      ctx.strokeStyle = isSelected ? '#facc15' : '#ffffff';
      ctx.stroke();
    }
  }

  let fontSize = 17;
  if (safeLine.length === 3) fontSize = 13.5;
  else if (safeLine.length >= 4) fontSize = 11;

  ctx.font = `800 ${fontSize}px ${activeTheme === 'dispatch' ? '"JetBrains Mono", monospace' : '"Plus Jakarta Sans", Inter, sans-serif'}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(safeLine, cx, cy + 0.5);

  const imgData = ctx.getImageData(0, 0, width, height);
  if (!map.hasImage(iconId)) {
    map.addImage(iconId, imgData, { pixelRatio: 2 });
  }
  registeredIcons.add(iconId);
  return iconId;
}

export function clearOldThemeBadgeSprites(map, registeredIcons, keepTheme) {
  if (!map) return;
  const keepPrefix = `badge-${keepTheme}-`;
  for (const id of Array.from(registeredIcons)) {
    if (id.startsWith('badge-') && !id.startsWith(keepPrefix)) {
      if (map.hasImage(id)) {
        try {
          map.removeImage(id);
        } catch {}
      }
      registeredIcons.delete(id);
    }
  }
}
