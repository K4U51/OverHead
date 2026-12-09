import * as THREE from 'three';
import { WORLD_LANDMASS_POLYGONS } from '../data/worldCoastlines';

function lonToX(lon: number, width: number): number {
  return ((lon + 180) / 360) * width;
}

function latToY(lat: number, height: number): number {
  return ((90 - lat) / 180) * height;
}

/**
 * Generates a high-resolution procedural equirectangular Earth texture (2048x1024)
 * with ocean bathymetry, simplified real-world continents, coastal rim strokes,
 * and subtle lat/lon graticules. Zero external asset dependencies.
 */
export function createEarthTextures(maxAnisotropy: number): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const width = 2048;
  const height = 1024;

  // Color / Albedo Canvas
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Deep ocean gradient (polar abyssal -> equatorial slate)
  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0, '#0c1726');
  oceanGrad.addColorStop(0.25, '#091423');
  oceanGrad.addColorStop(0.5, '#0b192b');
  oceanGrad.addColorStop(0.75, '#091423');
  oceanGrad.addColorStop(1, '#0d1928');
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  // Subtle lat/lon graticule grid (every 15 deg)
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = lonToX(lon, width);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = latToY(lat, height);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  // Equator & Prime Meridian slightly crisper
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.beginPath();
  ctx.moveTo(0, latToY(0, height));
  ctx.lineTo(width, latToY(0, height));
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(lonToX(0, width), 0);
  ctx.lineTo(lonToX(0, width), height);
  ctx.stroke();

  // Coastal shelf halo
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const poly of WORLD_LANDMASS_POLYGONS) {
    if (poly.length < 3) continue;
    ctx.beginPath();
    poly.forEach(([lon, lat], idx) => {
      const x = lonToX(lon, width);
      const y = latToY(lat, height);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.strokeStyle = 'rgba(14, 116, 144, 0.25)';
    ctx.lineWidth = 10;
    ctx.stroke();
  }
  ctx.restore();

  // Landmass fill + crisp shoreline outline
  for (const poly of WORLD_LANDMASS_POLYGONS) {
    if (poly.length < 3) continue;
    ctx.beginPath();
    poly.forEach(([lon, lat], idx) => {
      const x = lonToX(lon, width);
      const y = latToY(lat, height);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();

    ctx.fillStyle = '#172536';
    ctx.fill();

    ctx.strokeStyle = '#3b648a';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Roughness Map (Oceans satin = ~0.72, Land matte = ~0.94)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = 1024;
  roughCanvas.height = 512;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = '#b8b8b8';
  rCtx.fillRect(0, 0, 1024, 512);

  for (const poly of WORLD_LANDMASS_POLYGONS) {
    if (poly.length < 3) continue;
    rCtx.beginPath();
    poly.forEach(([lon, lat], idx) => {
      const x = lonToX(lon, 1024);
      const y = latToY(lat, 512);
      if (idx === 0) rCtx.moveTo(x, y);
      else rCtx.lineTo(x, y);
    });
    rCtx.closePath();
    rCtx.fillStyle = '#f0f0f0';
    rCtx.fill();
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = maxAnisotropy;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.colorSpace = THREE.NoColorSpace;
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  roughnessMap.anisotropy = maxAnisotropy;
  roughnessMap.needsUpdate = true;

  return { map, roughnessMap };
}
