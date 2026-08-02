import {
  canOverwriteLocation,
  isMeetingGuessSource,
  LOCATION_SOURCE,
  LOCATION_TAG_SOURCES,
  locationSourceRank,
} from './location-provenance';

describe('location-provenance — authority ladder', () => {
  it('should rank sources manual > website > addressbook > linkedin > meeting-guess', () => {
    const manual = locationSourceRank(null); // hand-authored / manual edit
    const group = locationSourceRank(LOCATION_SOURCE.manualGroup); // 'location'
    const website = locationSourceRank(LOCATION_SOURCE.website);
    const addressbook = locationSourceRank(LOCATION_SOURCE.addressbook);
    const linkedin = locationSourceRank(LOCATION_SOURCE.linkedin);
    const guess = locationSourceRank(LOCATION_SOURCE.meetingGuess);

    expect(manual).toBeGreaterThanOrEqual(group);
    expect(group).toBeGreaterThan(website);
    expect(website).toBeGreaterThan(addressbook);
    expect(addressbook).toBeGreaterThan(linkedin);
    expect(linkedin).toBeGreaterThan(guess);
  });

  it('should treat an unknown/null source as top (manual) authority', () => {
    const unknown = locationSourceRank('something-else');
    const guess = locationSourceRank(LOCATION_SOURCE.meetingGuess);

    expect(unknown).toBeGreaterThan(guess);
    expect(unknown).toBe(locationSourceRank(null));
  });

  it('should only let a strictly-higher source overwrite an existing one', () => {
    const linkedinOverGuess = canOverwriteLocation(LOCATION_SOURCE.meetingGuess, LOCATION_SOURCE.linkedin);
    const guessOverLinkedin = canOverwriteLocation(LOCATION_SOURCE.linkedin, LOCATION_SOURCE.meetingGuess);
    const linkedinOverManual = canOverwriteLocation(LOCATION_SOURCE.manualGroup, LOCATION_SOURCE.linkedin);
    const sameSource = canOverwriteLocation(LOCATION_SOURCE.linkedin, LOCATION_SOURCE.linkedin);

    expect(linkedinOverGuess).toBe(true);
    expect(guessOverLinkedin).toBe(false);
    expect(linkedinOverManual).toBe(false);
    expect(sameSource).toBe(false);
  });

  it('should identify a meeting-guess source', () => {
    const guess = isMeetingGuessSource(LOCATION_SOURCE.meetingGuess);
    const notGuess = isMeetingGuessSource(LOCATION_SOURCE.linkedin);
    const nullSource = isMeetingGuessSource(null);

    expect(guess).toBe(true);
    expect(notGuess).toBe(false);
    expect(nullSource).toBe(false);
  });

  it('should expose the roster-readable tag sources (manual group, linkedin, meeting-guess)', () => {
    const sources = [...LOCATION_TAG_SOURCES].sort();

    expect(sources).toEqual(['linkedin', 'location', 'meeting-guess']);
  });
});
