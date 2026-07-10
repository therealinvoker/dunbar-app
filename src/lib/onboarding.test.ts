/// <reference types="jest" />
import {
  MIN_INNER_CIRCLE,
  innerCircleGate,
  innerCirclePrompt,
} from './onboarding';

describe('innerCircleGate', () => {
  it('should not be satisfied with fewer than the minimum', () => {
    const gate = innerCircleGate(2);

    expect(gate.count).toBe(2);
    expect(gate.remaining).toBe(MIN_INNER_CIRCLE - 2);
    expect(gate.satisfied).toBe(false);
  });

  it('should be satisfied exactly at the minimum', () => {
    const gate = innerCircleGate(MIN_INNER_CIRCLE);

    expect(gate.remaining).toBe(0);
    expect(gate.satisfied).toBe(true);
  });

  it('should stay satisfied above the minimum without a negative remaining', () => {
    const gate = innerCircleGate(MIN_INNER_CIRCLE + 3);

    expect(gate.remaining).toBe(0);
    expect(gate.satisfied).toBe(true);
  });

  it('should coerce junk or negative counts to zero', () => {
    const negative = innerCircleGate(-4);
    const nan = innerCircleGate(Number.NaN);

    expect(negative.count).toBe(0);
    expect(negative.remaining).toBe(MIN_INNER_CIRCLE);
    expect(nan.count).toBe(0);
    expect(nan.satisfied).toBe(false);
  });

  it('should honor a custom minimum', () => {
    const gate = innerCircleGate(3, 3);

    expect(gate.satisfied).toBe(true);
  });
});

describe('innerCirclePrompt', () => {
  it('should return an empty string once satisfied', () => {
    const prompt = innerCirclePrompt(0);

    expect(prompt).toBe('');
  });

  it('should use the singular form for the final person', () => {
    const prompt = innerCirclePrompt(1);

    expect(prompt).toBe('Add 1 more person to your Inner circle to finish.');
  });

  it('should use the plural form for several remaining', () => {
    const prompt = innerCirclePrompt(3);

    expect(prompt).toBe('Add 3 more people to your Inner circle to finish.');
  });
});
