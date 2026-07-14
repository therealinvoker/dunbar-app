/// <reference types="jest" />
import { decodeHtmlEntities, htmlToInlineText, htmlToPlainText } from './html-entities';

describe('decodeHtmlEntities', () => {
  it('should decode the numeric decimal apostrophe entity', () => {
    const result = decodeHtmlEntities('Vancouver&#39;s newest restaurant');

    expect(result).toBe("Vancouver's newest restaurant");
  });

  it('should decode the hex apostrophe entity', () => {
    const result = decodeHtmlEntities('Vancouver&#x27;s spot');

    expect(result).toBe("Vancouver's spot");
  });

  it('should decode common named entities', () => {
    const result = decodeHtmlEntities('Tom &amp; Jerry said &quot;hi&quot; &lt;here&gt;');

    expect(result).toBe('Tom & Jerry said "hi" <here>');
  });

  it('should decode the apos and nbsp named entities', () => {
    const result = decodeHtmlEntities('it&apos;s&nbsp;done');

    expect(result).toBe("it's done");
  });

  it('should decode an uppercase hex reference', () => {
    const result = decodeHtmlEntities('&#X27;');

    expect(result).toBe("'");
  });

  it('should decode multiple entities in one string', () => {
    const result = decodeHtmlEntities('a &amp; b &#39; c &#x27; d');

    expect(result).toBe("a & b ' c ' d");
  });

  it('should leave text without entities unchanged', () => {
    const result = decodeHtmlEntities('plain text, no entities');

    expect(result).toBe('plain text, no entities');
  });

  it('should be idempotent on already-decoded text', () => {
    const once = decodeHtmlEntities('Vancouver&#39;s');
    const twice = decodeHtmlEntities(once);

    expect(twice).toBe("Vancouver's");
  });

  it('should leave unknown named entities untouched', () => {
    const result = decodeHtmlEntities('a &bogus; b');

    expect(result).toBe('a &bogus; b');
  });

  it('should leave out-of-range numeric references untouched', () => {
    const result = decodeHtmlEntities('&#1114113;');

    expect(result).toBe('&#1114113;');
  });

  it('should return an empty string unchanged', () => {
    const result = decodeHtmlEntities('');

    expect(result).toBe('');
  });

  it('should decode a higher-plane numeric reference (emoji)', () => {
    const result = decodeHtmlEntities('smile &#128512;');

    expect(result).toBe('smile \u{1F600}');
  });
});

describe('htmlToPlainText', () => {
  it('should strip inline tags like <b> keeping the text', () => {
    const result = htmlToPlainText('<b>Booked by</b> Gary');

    expect(result).toBe('Booked by Gary');
  });

  it('should convert <br> and <br/> to line breaks', () => {
    const result = htmlToPlainText('one<br>two<br/>three<br />four');

    expect(result).toBe('one\ntwo\nthree\nfour');
  });

  it('should turn block-close tags into line breaks', () => {
    const result = htmlToPlainText('<p>Para one</p><p>Para two</p>');

    expect(result).toBe('Para one\nPara two');
  });

  it('should keep the link text and drop <a href> tags', () => {
    const result = htmlToPlainText('Email <a href="mailto:gary@resolutai.com">Gary</a>');

    expect(result).toBe('Email Gary');
  });

  it('should handle nested tags', () => {
    const result = htmlToPlainText('<div><b><i>Deeply</i> nested</b></div>');

    expect(result).toBe('Deeply nested');
  });

  it('should flatten <ul>/<li> lists to lines', () => {
    const result = htmlToPlainText('<ul><li>First</li><li>Second</li></ul>');

    expect(result).toBe('First\nSecond');
  });

  it('should decode entities AFTER stripping so a decoded angle bracket is not treated as a tag', () => {
    const result = htmlToPlainText('a &lt;b&gt; c &amp; d');

    expect(result).toBe('a <b> c & d');
  });

  it('should collapse excessive blank lines to a single blank line', () => {
    const result = htmlToPlainText('top<br><br><br><br>bottom');

    expect(result).toBe('top\n\nbottom');
  });

  it('should render the screenshot description as readable plain text', () => {
    const input =
      '<b>Booked by</b>\nGary Amaral\ngary@resolutai.com\n<br><b>Agenda</b>\nResolutAI';
    const result = htmlToPlainText(input);

    expect(result).toBe('Booked by\nGary Amaral\ngary@resolutai.com\n\nAgenda\nResolutAI');
  });

  it('should return empty/blank input unchanged-ish', () => {
    expect(htmlToPlainText('')).toBe('');
    expect(htmlToPlainText('   ')).toBe('');
  });
});

describe('htmlToInlineText', () => {
  it('should flatten line breaks to single spaces', () => {
    const input =
      '<b>Booked by</b>\nGary Amaral\ngary@resolutai.com\n<br><b>Agenda</b>\nResolutAI';
    const result = htmlToInlineText(input);

    expect(result).toBe('Booked by Gary Amaral gary@resolutai.com Agenda ResolutAI');
  });

  it('should leave clean single-line text unchanged', () => {
    const result = htmlToInlineText('Teppan Village, Kihei');

    expect(result).toBe('Teppan Village, Kihei');
  });
});
