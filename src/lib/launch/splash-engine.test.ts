// src/lib/launch/splash-engine.test.ts
import { describe, it, expect } from 'vitest';
import {
  POOL_SIZE,
  acquireParticle,
  releaseParticle,
  resetParticle,
  spawnParticle,
  type Particle,
} from './splash-engine';

function emptyPool(): Particle[] {
  return Array.from({ length: POOL_SIZE }, () => ({
    x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 0, size: 0, opacity: 0,
    rotation: 0, rotVel: 0, kind: 'gold-dust' as const, color: '#FFFFFF',
    seed: 0, active: false,
  }));
}

describe('splash engine', () => {
  it('acquires an inactive slot and releases it back', () => {
    const pool = emptyPool();
    const p = acquireParticle(pool);
    expect(p).not.toBeNull();
    expect(p!.active).toBe(true);
    releaseParticle(pool, p!);
    expect(p!.active).toBe(false);
  });

  it('returns null when every slot is busy (no unbounded allocation)', () => {
    const pool = emptyPool();
    for (let i = 0; i < POOL_SIZE; i++) expect(acquireParticle(pool)).not.toBeNull();
    expect(acquireParticle(pool)).toBeNull();
  });

  it('resetParticle writes every field and marks the particle active', () => {
    const p = emptyPool()[0];
    resetParticle(p, 'coin', 800, 600, true);
    expect(p.active).toBe(true);
    expect(p.kind).toBe('coin');
    expect(p.life).toBe(0);
    expect(p.maxLife).toBeGreaterThan(0);
    expect(p.x).toBeCloseTo(400, 0);
    expect(p.y).toBeCloseTo(300, 0);
  });

  it('spawnParticle returns a fresh active particle with the requested kind', () => {
    const p = spawnParticle('sparkle', 100, 100, false);
    expect(p.kind).toBe('sparkle');
    expect(p.active).toBe(true);
    expect(p.size).toBeGreaterThan(0);
  });

  it('gold-dust rises from below the viewport when not spawned from centre', () => {
    const p = spawnParticle('gold-dust', 100, 100, false);
    expect(p.vy).toBeLessThan(0);
    expect(p.y).toBeGreaterThanOrEqual(100);
  });
});
