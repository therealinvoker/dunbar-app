/// <reference types="jest" />
import * as MailComposer from 'expo-mail-composer';
import { Linking, Platform } from 'react-native';

import {
  EMAIL_CLIENTS,
  EMAIL_CLIENT_SETTING_KEY,
  emailClientById,
  emailOutcomeCountsAsSent,
  getPreferredEmailClient,
  getPreferredEmailClientSync,
  parseEmailClientId,
  sendEmailViaPreferredClient,
  setPreferredEmailClient,
} from './email-client';

const mockGetSetting = jest.fn();
const mockGetSettingSync = jest.fn();
const mockSetSetting = jest.fn();
jest.mock('@/data/repository', () => ({
  getSetting: (key: string) => mockGetSetting(key),
  getSettingSync: (key: string) => mockGetSettingSync(key),
  setSetting: (key: string, value: string) => mockSetSetting(key, value),
}));

const mockBumpVersion = jest.fn();
jest.mock('@/data/store', () => ({
  bumpVersion: () => mockBumpVersion(),
}));

jest.mock('expo-mail-composer', () => ({
  isAvailableAsync: jest.fn(),
  composeAsync: jest.fn(),
  MailComposerStatus: { SENT: 'sent', SAVED: 'saved', CANCELLED: 'cancelled' },
}));

const mockedIsAvailable = MailComposer.isAvailableAsync as jest.MockedFunction<
  typeof MailComposer.isAvailableAsync
>;
const mockedCompose = MailComposer.composeAsync as jest.MockedFunction<
  typeof MailComposer.composeAsync
>;
const mockedOpenURL = Linking.openURL as jest.MockedFunction<typeof Linking.openURL>;

beforeEach(() => {
  mockGetSetting.mockReset();
  mockGetSettingSync.mockReset().mockReturnValue(undefined);
  mockSetSetting.mockReset().mockResolvedValue(undefined);
  mockBumpVersion.mockReset();
  mockedIsAvailable.mockReset().mockResolvedValue(true);
  mockedCompose.mockReset().mockResolvedValue({ status: MailComposer.MailComposerStatus.SENT });
  mockedOpenURL.mockReset().mockResolvedValue(undefined as never);
});

describe('parseEmailClientId', () => {
  it('should return the id for every registered client', () => {
    const ids = EMAIL_CLIENTS.map((client) => parseEmailClientId(client.id));

    expect(ids).toEqual(EMAIL_CLIENTS.map((client) => client.id));
  });

  it('should return undefined for unknown, empty, or nullish values', () => {
    const unknown = parseEmailClientId('fastmail');
    const empty = parseEmailClientId('');
    const nullish = parseEmailClientId(null);
    const missing = parseEmailClientId(undefined);

    expect(unknown).toBeUndefined();
    expect(empty).toBeUndefined();
    expect(nullish).toBeUndefined();
    expect(missing).toBeUndefined();
  });
});

describe('emailClientById', () => {
  it('should return the matching client entry', () => {
    const gmail = emailClientById('gmail');

    expect(gmail.id).toBe('gmail');
    expect(gmail.buildUrl).toBeInstanceOf(Function);
  });

  it('should default to Apple Mail for an undefined id', () => {
    const fallback = emailClientById(undefined);

    expect(fallback.id).toBe('apple');
    expect(fallback.buildUrl).toBeNull();
  });
});

describe('emailOutcomeCountsAsSent', () => {
  it('should count a real send, a saved draft, and a launched handoff as sent', () => {
    const sent = emailOutcomeCountsAsSent('sent');
    const saved = emailOutcomeCountsAsSent('saved');
    const opened = emailOutcomeCountsAsSent('opened');

    expect(sent).toBe(true);
    expect(saved).toBe(true);
    expect(opened).toBe(true);
  });

  it('should not count a cancelled or unavailable send', () => {
    const cancelled = emailOutcomeCountsAsSent('cancelled');
    const unavailable = emailOutcomeCountsAsSent('unavailable');

    expect(cancelled).toBe(false);
    expect(unavailable).toBe(false);
  });
});

describe('client compose deep links', () => {
  const params = { to: 'jane@example.com', subject: 'Hi there', body: 'Line one & two' };

  it('should build a Gmail compose URL with encoded to/subject/body', () => {
    const url = emailClientById('gmail').buildUrl?.(params);

    expect(url).toBe(
      'googlegmail://co?to=jane%40example.com&subject=Hi%20there&body=Line%20one%20%26%20two',
    );
  });

  it('should build an Outlook compose URL', () => {
    const url = emailClientById('outlook').buildUrl?.(params);

    expect(url).toBe(
      'ms-outlook://compose?to=jane%40example.com&subject=Hi%20there&body=Line%20one%20%26%20two',
    );
  });

  it('should build a Spark compose URL using the recipient param', () => {
    const url = emailClientById('spark').buildUrl?.(params);

    expect(url).toBe(
      'readdle-spark://compose?recipient=jane%40example.com&subject=Hi%20there&body=Line%20one%20%26%20two',
    );
  });

  it('should build a Yahoo compose URL with the extra mail path segment', () => {
    const url = emailClientById('yahoo').buildUrl?.(params);

    expect(url).toBe(
      'ymail://mail/compose?to=jane%40example.com&subject=Hi%20there&body=Line%20one%20%26%20two',
    );
  });

  it('should build a Proton Mail compose URL with a mailto sub-path', () => {
    const url = emailClientById('proton').buildUrl?.(params);

    expect(url).toBe(
      'protonmail://mailto:jane%40example.com?subject=Hi%20there&body=Line%20one%20%26%20two',
    );
  });
});

describe('sendEmailViaPreferredClient', () => {
  it('should compose through the system Apple Mail composer by default', async () => {
    const result = await sendEmailViaPreferredClient({
      to: 'jane@example.com',
      subject: 'Hi',
      body: 'Body',
      attachments: ['file://a.pdf'],
    });

    expect(mockedCompose).toHaveBeenCalledWith({
      recipients: ['jane@example.com'],
      subject: 'Hi',
      body: 'Body',
      attachments: ['file://a.pdf'],
    });
    expect(result).toEqual({ outcome: 'sent', client: 'apple' });
  });

  it('should fall back to a mailto handoff when the system composer is unavailable', async () => {
    mockedIsAvailable.mockResolvedValue(false);

    const result = await sendEmailViaPreferredClient({ to: 'jane@example.com', body: 'Hey' });

    const url = mockedOpenURL.mock.calls[0][0];
    expect(url.startsWith('mailto:jane@example.com')).toBe(true);
    expect(result).toEqual({ outcome: 'opened', client: 'apple' });
  });

  it('should open the chosen client’s deep link and report a launched handoff', async () => {
    const result = await sendEmailViaPreferredClient(
      { to: 'jane@example.com', subject: 'Hi', body: 'Body' },
      { client: 'gmail' },
    );

    expect(mockedOpenURL).toHaveBeenCalledWith(
      'googlegmail://co?to=jane%40example.com&subject=Hi&body=Body',
    );
    expect(mockedCompose).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: 'opened', client: 'gmail' });
  });

  it('should fall back to the system composer when the chosen deep link fails to open', async () => {
    mockedOpenURL.mockRejectedValue(new Error('no handler'));

    const result = await sendEmailViaPreferredClient(
      { to: 'jane@example.com', body: 'Body' },
      { client: 'gmail' },
    );

    expect(mockedOpenURL).toHaveBeenCalledWith('googlegmail://co?to=jane%40example.com&subject=&body=Body');
    expect(mockedCompose).toHaveBeenCalled();
    expect(result).toEqual({ outcome: 'sent', client: 'apple' });
  });

  it('should read the stored preference synchronously when no client is passed', async () => {
    mockGetSettingSync.mockReturnValue('outlook');

    await sendEmailViaPreferredClient({ to: 'jane@example.com', body: 'Body' });

    expect(mockGetSettingSync).toHaveBeenCalledWith(EMAIL_CLIENT_SETTING_KEY);
    expect(mockedOpenURL).toHaveBeenCalledWith('ms-outlook://compose?to=jane%40example.com&subject=&body=Body');
  });
});

describe('sendEmailViaPreferredClient on web/desktop', () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('should open a mailto: handoff directly and never touch expo-mail-composer', async () => {
    Platform.OS = 'web';

    const result = await sendEmailViaPreferredClient({
      to: 'jane@example.com',
      subject: 'Hi',
      body: 'Body',
    });

    const url = mockedOpenURL.mock.calls[0][0];
    expect(url).toBe('mailto:jane@example.com?subject=Hi&body=Body');
    expect(mockedIsAvailable).not.toHaveBeenCalled();
    expect(mockedCompose).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: 'opened', client: 'apple' });
  });

  it('should report unavailable when the mailto: open rejects on web', async () => {
    Platform.OS = 'web';
    mockedOpenURL.mockRejectedValue(new Error('no handler'));

    const result = await sendEmailViaPreferredClient({ to: 'jane@example.com' });

    expect(mockedCompose).not.toHaveBeenCalled();
    expect(result).toEqual({ outcome: 'unavailable', client: 'apple' });
  });
});

describe('preference storage', () => {
  it('should persist the chosen client and nudge reactive readers', async () => {
    await setPreferredEmailClient('spark');

    expect(mockSetSetting).toHaveBeenCalledWith(EMAIL_CLIENT_SETTING_KEY, 'spark');
    expect(mockBumpVersion).toHaveBeenCalledTimes(1);
  });

  it('should read the stored preference asynchronously, narrowing invalid values', async () => {
    mockGetSetting.mockResolvedValueOnce('yahoo');
    mockGetSetting.mockResolvedValueOnce('junk');

    const valid = await getPreferredEmailClient();
    const invalid = await getPreferredEmailClient();

    expect(valid).toBe('yahoo');
    expect(invalid).toBeUndefined();
  });

  it('should read the stored preference synchronously', () => {
    mockGetSettingSync.mockReturnValue('proton');

    const chosen = getPreferredEmailClientSync();

    expect(chosen).toBe('proton');
  });
});
