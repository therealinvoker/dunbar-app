/// <reference types="jest" />
import { edgeSwipeWidth, pageFromOffset } from './pager';

const W = 390;
const N = 5;

describe('pageFromOffset', () => {
  it('should return 0 at the resting offset for the first page', () => {
    const page = pageFromOffset(0, W, N);

    expect(page).toBe(0);
  });

  it('should return the exact page at each page-aligned offset', () => {
    const page1 = pageFromOffset(-W, W, N);
    const page2 = pageFromOffset(-2 * W, W, N);
    const lastPage = pageFromOffset(-(N - 1) * W, W, N);

    expect(page1).toBe(1);
    expect(page2).toBe(2);
    expect(lastPage).toBe(N - 1);
  });

  it('should stay on the current page until the drag passes the midpoint', () => {
    const justBeforeMidpoint = pageFromOffset(-(W / 2 - 1), W, N);
    const justAfterMidpoint = pageFromOffset(-(W / 2 + 1), W, N);

    expect(justBeforeMidpoint).toBe(0);
    expect(justAfterMidpoint).toBe(1);
  });

  it('should clamp offsets beyond the last page to the last index', () => {
    const page = pageFromOffset(-(N + 3) * W, W, N);

    expect(page).toBe(N - 1);
  });

  it('should clamp a positive (over-drag) offset to the first index', () => {
    const page = pageFromOffset(120, W, N);

    expect(page).toBe(0);
  });

  it('should return 0 for a zero width so a pre-layout call is safe', () => {
    const page = pageFromOffset(-100, 0, N);

    expect(page).toBe(0);
  });

  it('should return 0 for an empty pager', () => {
    const page = pageFromOffset(-100, W, 0);

    expect(page).toBe(0);
  });
});

describe('edgeSwipeWidth', () => {
  it('should return the min width for a narrow phone', () => {
    const width = edgeSwipeWidth(300);

    expect(width).toBe(48);
  });

  it('should use ~15% of width on a typical phone', () => {
    const width = edgeSwipeWidth(390);

    expect(width).toBe(59);
  });

  it('should cap at the max width on a wide screen', () => {
    const width = edgeSwipeWidth(800);

    expect(width).toBe(64);
  });

  it('should return the min width for a non-positive screen width', () => {
    const width = edgeSwipeWidth(0);

    expect(width).toBe(48);
  });
});
