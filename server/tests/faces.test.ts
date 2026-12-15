import { describe, expect, it } from 'vitest';
import { maskFrame, trackFaces } from '../src/faces.js';

const left = { x: 0.1, y: 0.2, w: 0.2, h: 0.4 };
const right = { ...left, x: 0.7 };

describe('face masks', () => {
  it('preserves IDs when two detections change order and interpolates a missed frame', () => {
    const rows = trackFaces([[left, right], [right], [right, { ...left, x: 0.16 }]]);
    expect(rows[2]?.map((f) => f.id)).toEqual([2, 1]);
    expect(rows[1]?.find((f) => f.id === 1)?.x).toBeCloseTo(0.13);
    expect(rows[1]).toHaveLength(2);
  });
  it('does not smear across a long disappearance', () => {
    const rows = trackFaces([[left], [], [], [], [], [left]]);
    expect(rows[5]?.[0]?.id).toBe(2);
    expect(rows[3]).toEqual([]);
  });
  it('clips expanded ellipses at the edge and leaves the background black', () => {
    const frame = maskFrame([{ ...left, id: 1, x: -0.08 }], 100, 100, 50);
    expect(frame.length).toBe(10000);
    expect(frame[4000]).toBe(255);
    expect(frame[3999]).toBe(0);
    expect(frame[4050]).toBe(0);
    expect(maskFrame([], 32, 32, 0).some(Boolean)).toBe(false);
  });
});
