/// <reference types="jest" />
import { shouldShowAssistantIntro } from './assistant-intro';

describe('shouldShowAssistantIntro', () => {
  it('should show the intro when the flag is unset', () => {
    const show = shouldShowAssistantIntro(undefined);

    expect(show).toBe(true);
  });

  it('should hide the intro once the flag is marked seen', () => {
    const show = shouldShowAssistantIntro('1');

    expect(show).toBe(false);
  });

  it('should re-arm the intro when the flag is cleared to "0"', () => {
    const show = shouldShowAssistantIntro('0');

    expect(show).toBe(true);
  });
});
