// src/lib/launch/splash-engine.ts
// Pure particle physics, pooling and canvas drawing for the golden splash.
// No React lifecycle: the component owns the canvas, this owns the maths.
export type ParticleType = 'gold-dust' | 'coin' | 'sparkle';

// Static palette — kept as constants so the draw loop never builds colour strings.
const COIN_RIM_COLOR = 'rgb(255, 255, 255)';
const COIN_GLYPH_COLOR = 'rgb(8, 6, 0)';
const SPARKLE_CORE_COLOR = 'rgb(255, 245, 215)';
const FONT_CACHE = new Map<number, string>();
function cacheFont(px: number): string {
  const font = `bold ${px}px sans-serif`;
  FONT_CACHE.set(px, font);
  return font;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  opacity: number;
  rotation: number;
  rotVel: number;
  kind: ParticleType;
  color: string;
  seed: number;
  active?: boolean;
}

// Pre-rendered offscreen sprite caches for static radial gradients
// to eliminate CanvasGradient allocations per particle per frame.
let cachedDustCanvas: HTMLCanvasElement | null = null;
let cachedCoinCanvas: HTMLCanvasElement | null = null;
let cachedSparkleCanvas: HTMLCanvasElement | null = null;

const SPRITE_SIZE = 64; // 64x64 canvas sprite with center at (32, 32), radius 32

/** Test/teardown helper: drop the module-level sprite caches. */
export function resetParticleSpriteCaches(): void {
  cachedDustCanvas = null;
  cachedCoinCanvas = null;
  cachedSparkleCanvas = null;
}

function getDustSprite(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!cachedDustCanvas) {
    const canvas = document.createElement('canvas');
    canvas.width = SPRITE_SIZE;
    canvas.height = SPRITE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const center = SPRITE_SIZE / 2;
    const grad = ctx.createRadialGradient(center, center, 0, center, center, center);
    grad.addColorStop(0, 'rgba(245, 215, 66, 1)');
    grad.addColorStop(1, 'rgba(201, 150, 12, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(center, center, center, 0, Math.PI * 2);
    ctx.fill();
    cachedDustCanvas = canvas;
  }
  return cachedDustCanvas;
}

function getCoinSprite(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!cachedCoinCanvas) {
    const canvas = document.createElement('canvas');
    canvas.width = SPRITE_SIZE;
    canvas.height = SPRITE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const center = SPRITE_SIZE / 2;
    const grad = ctx.createRadialGradient(center, center, 0, center, center, center);
    grad.addColorStop(0, 'rgba(245, 215, 66, 1)');
    grad.addColorStop(0.8, 'rgba(201, 150, 12, 1)');
    grad.addColorStop(1, 'rgba(130, 90, 5, 1)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(center, center, center, 0, Math.PI * 2);
    ctx.fill();
    cachedCoinCanvas = canvas;
  }
  return cachedCoinCanvas;
}

function getSparkleSprite(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!cachedSparkleCanvas) {
    const canvas = document.createElement('canvas');
    canvas.width = SPRITE_SIZE;
    canvas.height = SPRITE_SIZE;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const center = SPRITE_SIZE / 2;
    const grad = ctx.createRadialGradient(center, center, 0, center, center, center);
    grad.addColorStop(0, 'rgba(245, 215, 66, 0.4)');
    grad.addColorStop(1, 'rgba(245, 215, 66, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(center, center, center, 0, Math.PI * 2);
    ctx.fill();
    cachedSparkleCanvas = canvas;
  }
  return cachedSparkleCanvas;
}

export function drawGoldDust(ctx: CanvasRenderingContext2D, p: Particle) {
  const sprite = getDustSprite();
  if (sprite) {
    ctx.save();
    ctx.globalAlpha = p.opacity;
    ctx.drawImage(sprite, p.x - p.size, p.y - p.size, p.size * 2, p.size * 2);
    ctx.restore();
  } else {
    const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.size);
    grad.addColorStop(0, `rgba(245, 215, 66, ${p.opacity})`);
    grad.addColorStop(1, `rgba(201, 150, 12, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function drawCoin(ctx: CanvasRenderingContext2D, p: Particle) {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.rotation);
  const squish = Math.abs(Math.cos(p.rotation));
  ctx.scale(1, Math.max(0.1, squish));
  
  const sprite = getCoinSprite();
  if (sprite) {
    ctx.save();
    ctx.globalAlpha = p.opacity;
    ctx.drawImage(sprite, -p.size, -p.size, p.size * 2, p.size * 2);
    ctx.restore();
  } else {
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, p.size);
    grad.addColorStop(0, `rgba(245, 215, 66, ${p.opacity})`);
    grad.addColorStop(0.8, `rgba(201, 150, 12, ${p.opacity})`);
    grad.addColorStop(1, `rgba(130, 90, 5, ${p.opacity})`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, p.size, 0, Math.PI * 2);
    ctx.fill();
  }
  
  // The cached-sprite branch leaves the sprite's path open. Start a fresh
  // rim path explicitly or ctx.stroke() redraws a ghost of the sprite arc.
  ctx.beginPath();
  ctx.arc(0, 0, p.size, 0, Math.PI * 2);

  // Constant colour strings + globalAlpha: no per-frame rgba() template allocation.
  ctx.strokeStyle = COIN_RIM_COLOR;
  ctx.globalAlpha = p.opacity * 0.5;
  ctx.lineWidth = 1;
  ctx.stroke();

  if (p.size > 8) {
    ctx.fillStyle = COIN_GLYPH_COLOR;
    ctx.globalAlpha = p.opacity * 0.7;
    // Font size is quantised to a 1px step so the string is reused per sprite size.
    const fontPx = Math.round(p.size * 1.1);
    ctx.font = FONT_CACHE.get(fontPx) ?? cacheFont(fontPx);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✦", 0, 0);
  }
  ctx.restore();
}

export function drawSparkle(ctx: CanvasRenderingContext2D, p: Particle) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.translate(p.x, p.y);
  ctx.rotate(p.rotation);
  
  const sprite = getSparkleSprite();
  if (sprite) {
    ctx.save();
    ctx.globalAlpha = p.opacity;
    ctx.drawImage(sprite, -p.size * 2, -p.size * 2, p.size * 4, p.size * 4);
    ctx.restore();
  } else {
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, p.size * 2);
    grad.addColorStop(0, `rgba(245, 215, 66, ${p.opacity * 0.4})`);
    grad.addColorStop(1, 'rgba(245, 215, 66, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, p.size * 2, 0, Math.PI * 2);
    ctx.fill();
  }
  
  ctx.fillStyle = SPARKLE_CORE_COLOR;
  ctx.globalAlpha = p.opacity;
  ctx.beginPath();
  const rOuter = p.size;
  ctx.moveTo(0, -rOuter);
  ctx.quadraticCurveTo(0, 0, rOuter, 0);
  ctx.quadraticCurveTo(0, 0, 0, rOuter);
  ctx.quadraticCurveTo(0, 0, -rOuter, 0);
  ctx.quadraticCurveTo(0, 0, 0, -rOuter);
  ctx.closePath();
  ctx.fill();
  
  ctx.restore();
}

export function resetParticle(
  p: Particle,
  kind: ParticleType,
  w: number,
  h: number,
  fromCenter: boolean = false
): Particle {
  const seed = Math.random();
  let maxLife = 0;
  let size = 0;
  const rotation = Math.random() * Math.PI * 2;
  let rotVel = 0;
  let color = '#FFFFFF';
  let x = 0;
  let y = 0;
  let vx = 0;
  let vy = 0;

  if (kind === 'gold-dust') {
    maxLife = 60 + Math.random() * 40;
    size = 2 + Math.random() * 3;
    rotVel = (Math.random() - 0.5) * 0.05;
    color = '#F5D742';

    if (fromCenter) {
      x = w / 2 + (Math.random() - 0.5) * 40;
      y = h / 2 + (Math.random() - 0.5) * 40;
    } else {
      x = Math.random() * w;
      y = h + Math.random() * 20;
    }
    vx = (Math.random() - 0.5) * 1.5;
    vy = -2 - Math.random() * 2;
  } else if (kind === 'coin') {
    maxLife = 100 + Math.random() * 60;
    size = 6 + Math.random() * 6;
    rotVel = (Math.random() - 0.5) * 0.1;
    color = '#C9960C';

    if (fromCenter) {
      x = w / 2;
      y = h / 2;
      const angle = Math.random() * Math.PI * 2;
      const speed = 2 + Math.random() * 4;
      vx = Math.cos(angle) * speed;
      vy = Math.sin(angle) * speed - 2;
    } else {
      x = Math.random() * w;
      y = h + Math.random() * 20;
      vx = (Math.random() - 0.5) * 2;
      vy = -3 - Math.random() * 3;
    }
  } else {
    maxLife = 50 + Math.random() * 30;
    size = 3 + Math.random() * 5;
    rotVel = (Math.random() - 0.5) * 0.2;
    color = '#FFFFFF';

    if (fromCenter) {
      x = w / 2;
      y = h / 2;
    } else {
      x = Math.random() * w;
      y = Math.random() * h;
    }
    const angle = Math.random() * Math.PI * 2;
    const speed = 1.5 + Math.random() * 3;
    vx = Math.cos(angle) * speed;
    vy = Math.sin(angle) * speed;
  }

  p.x = x;
  p.y = y;
  p.vx = vx;
  p.vy = vy;
  p.life = 0;
  p.maxLife = maxLife;
  p.size = size;
  p.opacity = 0;
  p.rotation = rotation;
  p.rotVel = rotVel;
  p.kind = kind;
  p.color = color;
  p.seed = seed;
  p.active = true;
  return p;
}

export function spawnParticle(
  kind: ParticleType,
  w: number,
  h: number,
  fromCenter: boolean = false
): Particle {
  const p: Particle = {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    life: 0,
    maxLife: 0,
    size: 0,
    opacity: 0,
    rotation: 0,
    rotVel: 0,
    kind,
    color: '#FFFFFF',
    seed: 0,
    active: true,
  };
  return resetParticle(p, kind, w, h, fromCenter);
}

export const POOL_SIZE = 120;

export function acquireParticle(pool: Particle[]): Particle | null {
  const p = pool.find((item) => !item.active);
  if (p) {
    p.active = true;
    return p;
  }
  return null;
}

export function releaseParticle(pool: Particle[], p: Particle) {
  p.active = false;
}

/** Dust spawn cadence in 60fps-frame equivalents (~50ms at any refresh rate). */
export const DUST_SPAWN_INTERVAL = 3;

/**
 * Time-based dust spawn scheduler. `dt` is normalized to 60fps frame
 * equivalents, so a 144Hz display no longer spawns 2.4x as many particles.
 */
export function advanceDustSpawn(
  accum: number,
  dt: number
): { accum: number; spawn: boolean } {
  const next = accum + dt;
  if (next >= DUST_SPAWN_INTERVAL) {
    return { accum: next - DUST_SPAWN_INTERVAL, spawn: true };
  }
  return { accum: next, spawn: false };
}
