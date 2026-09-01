/// <reference types="jest" />
const mockGetSetting = jest.fn();
const mockSetSetting = jest.fn(async () => {});

jest.mock('@/data/repository', () => ({
  getSetting: (key: string) => mockGetSetting(key),
  setSetting: (key: string, value: string) => mockSetSetting(key, value),
}));

import {
  AUTOMATION_MESSAGES_GRANTED_KEY,
  getAutomationGranted,
  setAutomationGranted,
} from './automation-permission';

beforeEach(() => {
  mockGetSetting.mockReset();
  mockSetSetting.mockReset();
  mockSetSetting.mockResolvedValue(undefined);
});

describe('getAutomationGranted', () => {
  it('is true only when the stored flag is exactly "1"', async () => {
    mockGetSetting.mockResolvedValueOnce('1');
    expect(await getAutomationGranted()).toBe(true);
    expect(mockGetSetting).toHaveBeenCalledWith(AUTOMATION_MESSAGES_GRANTED_KEY);
  });

  it('is false for an empty / missing / other value', async () => {
    mockGetSetting.mockResolvedValueOnce('');
    expect(await getAutomationGranted()).toBe(false);
    mockGetSetting.mockResolvedValueOnce(undefined);
    expect(await getAutomationGranted()).toBe(false);
  });

  it('defaults to false (never assumes a grant) when the read throws', async () => {
    mockGetSetting.mockRejectedValueOnce(new Error('no db'));
    expect(await getAutomationGranted()).toBe(false);
  });
});

describe('setAutomationGranted', () => {
  it('persists "1" when granted and "" when not', () => {
    setAutomationGranted(true);
    expect(mockSetSetting).toHaveBeenCalledWith(AUTOMATION_MESSAGES_GRANTED_KEY, '1');
    setAutomationGranted(false);
    expect(mockSetSetting).toHaveBeenCalledWith(AUTOMATION_MESSAGES_GRANTED_KEY, '');
  });
});
