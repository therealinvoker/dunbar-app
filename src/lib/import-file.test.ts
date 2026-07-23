/// <reference types="jest" />
import { parseCsvText } from './import-file';

// import-file re-exports from the repository (importSpreadsheetPeople), which
// opens the SQLite-backed db at module load. Stub it to the no-db path so these
// pure-mapping tests run without a native binding (jest hoists this above the
// import above at transform time).
jest.mock('@/data/db', () => ({ db: null, expoDb: null, hasDatabase: false }));

describe('parseCsvText — profile columns', () => {
  it('should map birthday, mailing address, and notes columns to person fields', () => {
    const csv = [
      'Name,Email,Phone,Birthday,Mailing Address,Notes',
      'Jordan Alvarez,jordan@example.com,+1 415 555 0142,3/14/1990,"123 Oak St, Portland, OR",College roommate',
    ].join('\n');

    const [person] = parseCsvText(csv);

    expect(person.name).toBe('Jordan Alvarez');
    expect(person.birthday).toEqual({ month: 3, day: 14, year: 1990 });
    expect(person.mailingAddress).toBe('123 Oak St, Portland, OR');
    expect(person.notes).toBe('College roommate');
  });

  it('should recognize header variants (DOB, Address, Note)', () => {
    const csv = ['Name,DOB,Address,Note', 'Priya Nair,11/2,"88 5th Ave, NYC",Met at conference'].join(
      '\n',
    );

    const [person] = parseCsvText(csv);

    expect(person.birthday).toEqual({ month: 11, day: 2, year: null });
    expect(person.mailingAddress).toBe('88 5th Ave, NYC');
    expect(person.notes).toBe('Met at conference');
  });

  it('should normalize an ISO (YYYY-MM-DD) birthday to month/day/year', () => {
    const csv = ['Name,Birthday', 'Sam Lee,1988-07-09'].join('\n');

    const [person] = parseCsvText(csv);

    expect(person.birthday).toEqual({ month: 7, day: 9, year: 1988 });
  });

  it('should leave birthday undefined when the cell is empty or unparseable', () => {
    const csv = ['Name,Birthday', 'No Date,not a date', 'Empty,'].join('\n');

    const [withBad, withEmpty] = parseCsvText(csv);

    expect(withBad.birthday).toBeUndefined();
    expect(withEmpty.birthday).toBeUndefined();
  });

  it('should not treat an "Email Address" column as the mailing address', () => {
    const csv = ['Name,Email Address', 'Casey Kim,casey@example.com'].join('\n');

    const [person] = parseCsvText(csv);

    expect(person.email).toBe('casey@example.com');
    expect(person.mailingAddress).toBeUndefined();
  });

  it('should leave the new fields undefined when their columns are absent', () => {
    const csv = ['Name,Email,Phone', 'Taylor Reed,taylor@example.com,555-0100'].join('\n');

    const [person] = parseCsvText(csv);

    expect(person.birthday).toBeUndefined();
    expect(person.mailingAddress).toBeUndefined();
    expect(person.notes).toBeUndefined();
    expect(person.photoUri).toBeUndefined();
  });

  it('should map a photo column carrying a data: image URI to photoUri', () => {
    const dataUri = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAA';
    const csv = [
      'name,phone,email,source,message_count,last_contacted_at,photo',
      `Ada Lovelace,,ada@example.com,imessage,12,2025-01-01T00:00:00Z,"${dataUri}"`,
    ].join('\n');

    const [person] = parseCsvText(csv);

    expect(person.photoUri).toBe(dataUri);
  });

  it('should ignore a non-data photo value (bare path / URL)', () => {
    const csv = ['Name,Photo', 'Grace Hopper,/var/tmp/grace.png'].join('\n');

    const [person] = parseCsvText(csv);

    expect(person.photoUri).toBeUndefined();
  });
});
