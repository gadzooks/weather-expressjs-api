import { distinctiveWords, isWinterRoute, nameFit, nameWords } from './names';

describe('nameWords', () => {
  it('drops trail numbers and filler, spells out numbers and "Mt."', () => {
    expect(nameWords('Mount Pilchuck Trail #700')).toEqual([
      'mount',
      'pilchuck'
    ]);
    expect(nameWords('Lake 22 (Lake Twenty-Two)')).toEqual([
      'lake',
      'twenty',
      'two',
      'lake',
      'twenty',
      'two'
    ]);
    expect(nameWords('Mt. Ellinor winter route')).toEqual(['mount', 'ellinor']);
    expect(nameWords(undefined)).toEqual([]);
  });

  it('keeps only the words that pick out a trail', () => {
    expect(distinctiveWords('Mount Si')).toEqual(['si']);
    expect(distinctiveWords('Snow Lake')).toEqual(['snow']);
  });
});

describe('nameFit', () => {
  it("is own for the hike's trail, with or without generic words", () => {
    expect(nameFit('Mount Si', 'Mount Si Trail')).toBe('own');
    expect(nameFit('Mount Dickerman', 'Dickerman Mountain Trail')).toBe('own');
    expect(nameFit('Lake Ingalls', 'Ingalls Way Trail')).toBe('own');
    expect(nameFit('Lake 22', 'Lake Twenty Two Trail')).toBe('own');
  });

  it('is other-branch when the trail adds its own word', () => {
    expect(nameFit('Mount Si', 'Old Si Trail')).toBe('other-branch');
    expect(nameFit('Mailbox Peak', 'Mailbox Peak Old Trail')).toBe(
      'other-branch'
    );
    expect(nameFit('Mailbox Peak - Old Trail', 'Mailbox Peak Old Trail')).toBe(
      'own'
    );
  });

  it('is none for other trails, generic words alone and no name', () => {
    expect(nameFit('Source Lake', 'Snow Lake Trail')).toBe('none');
    expect(nameFit('Annette Lake', 'Pratt Lake Trail')).toBe('none');
    expect(nameFit('Mount Si', undefined)).toBe('none');
  });
});

describe('isWinterRoute', () => {
  it('spots snowshoe and winter pages', () => {
    expect(isWinterRoute('snow-lake-snowshoe', 'Snow Lake')).toBe(true);
    expect(isWinterRoute('franklin-falls-winter', 'Franklin Falls')).toBe(true);
    expect(isWinterRoute('snow-lake', 'Snow Lake')).toBe(false);
  });
});
