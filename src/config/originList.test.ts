// originList.test.ts

import 'jest';
import { parseOriginList } from './originList';

describe('parseOriginList', () => {
  it('splits, trims and drops empty entries', () => {
    expect(parseOriginList(' http://a.com , https://b.com,,')).toEqual([
      'http://a.com',
      'https://b.com'
    ]);
  });

  it('returns [] for empty or missing values', () => {
    expect(parseOriginList('')).toEqual([]);
    expect(parseOriginList(undefined)).toEqual([]);
  });
});
