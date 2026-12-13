import { describe, expect, it } from 'vitest';
import {
  parseAllow,
  parseHold,
  parseName,
  parseSeconds,
  parseServiceNames,
  parseServices,
  parseWorkers,
} from '../src/action-inputs.js';

describe('parseServices', () => {
  it('reads name=port pairs separated by commas, new lines or both', () => {
    expect(parseServices('mongo=27017, cache=6379')).toEqual({ mongo: 27017, cache: 6379 });
    expect(parseServices('mongo = 27017\n\ncache=6379,\n')).toEqual({ mongo: 27017, cache: 6379 });
    expect(parseServices('db-1=1')).toEqual({ 'db-1': 1 });
  });

  it.each([
    ['', 'it is empty'],
    [' , \n', 'it is empty'],
    ['mongo', '"mongo" is not a name=port pair'],
    ['mongo=1=2', '"mongo=1=2" is not a name=port pair'],
    ['Mongo=27017', '"Mongo" is not a service name, which is lower case letters and digits joined by hyphens'],
    ['=27017', '"" is not a service name, which is lower case letters and digits joined by hyphens'],
    ['mongo=abc', '"abc" is not a port from 1 to 65535'],
    ['mongo=0', '"0" is not a port from 1 to 65535'],
    ['mongo=65536', '"65536" is not a port from 1 to 65535'],
    ['mongo=', '"" is not a port from 1 to 65535'],
    ['mongo=1,mongo=2', '"mongo" is listed twice'],
  ])('rejects "%s" with a full sentence', (value, reason) => {
    expect(() => parseServices(value)).toThrow(
      `Input services must list name=port pairs, such as db=5432, cache=6379; ${reason}.`,
    );
  });
});

describe('parseAllow', () => {
  it('reads GitHub logins separated by commas or new lines, in lower case, once each', () => {
    expect(parseAllow('')).toEqual([]);
    expect(parseAllow(' , \n')).toEqual([]);
    expect(parseAllow('DBlock, octo-cat\nocto-cat,dblock')).toEqual(['dblock', 'octo-cat']);
  });

  it.each(['a b', '-a', 'a--b', 'a_b', '@dblock', 'a'.repeat(40)])('rejects "%s" with a full sentence', (login) => {
    expect(() => parseAllow(`dblock, ${login}`)).toThrow(
      `Input allow must list GitHub logins separated by commas or new lines, such as dblock, octocat; "${login}" is not a login.`,
    );
  });
});

describe('parseHold', () => {
  it('reads minutes from 0 to 60, and nothing is 0', () => {
    expect(parseHold('', 3600)).toBe(0);
    expect(parseHold(' 0 ', 3600)).toBe(0);
    expect(parseHold('30', 3600)).toBe(30);
    expect(parseHold('60', 3600)).toBe(60);
    expect(parseHold('2', 120)).toBe(2);
  });

  it.each(['-1', '61', '1.5', 'many', '1e1'])('rejects "%s" with a full sentence', (value) => {
    expect(() => parseHold(value, 3600)).toThrow(
      `Input hold must be a whole number of minutes from 0 to 60, not "${value}".`,
    );
  });

  it('rejects a hold that is longer than the timeout', () => {
    expect(() => parseHold('3', 120)).toThrow(
      'Input hold must not be longer than timeout, which is 120 second(s), and 3 minute(s) are longer.',
    );
  });
});

describe('parseName', () => {
  it('reads a name like the name of a service, and falls back to tunnel', () => {
    expect(parseName('')).toBe('tunnel');
    expect(parseName('  ')).toBe('tunnel');
    expect(parseName(' my-db ')).toBe('my-db');
    expect(parseName('', 'other')).toBe('other');
  });

  it('rejects a name that a service could not have', () => {
    expect(() => parseName('My DB')).toThrow(
      'Input name must be lower case letters and digits joined by hyphens, not "My DB".',
    );
  });
});

describe('parseServiceNames', () => {
  it('reads a list of names, once each, or nothing for all of them', () => {
    expect(parseServiceNames('')).toBeUndefined();
    expect(parseServiceNames(' , ')).toBeUndefined();
    expect(parseServiceNames('mongo, cache\nmongo')).toEqual(['mongo', 'cache']);
  });

  it('rejects a name that a service could not have', () => {
    expect(() => parseServiceNames('mongo, No Good')).toThrow(
      'The name of a service must be lower case letters and digits joined by hyphens, not "No Good".',
    );
  });
});

describe('parseWorkers and parseSeconds', () => {
  it('read whole numbers, and an empty workers input means not to wait', () => {
    expect(parseWorkers('')).toBeUndefined();
    expect(parseWorkers(' 3 ')).toBe(3);
    expect(parseSeconds('timeout', '', 3600)).toBe(3600);
    expect(parseSeconds('timeout', '90', 3600)).toBe(90);
  });

  it.each(['0', '-1', '1.5', 'many', '99999999999999999999'])('reject %s', (value) => {
    expect(() => parseWorkers(value)).toThrow(`Input workers must be a whole number of at least 1, not "${value}".`);
    expect(() => parseSeconds('timeout', value, 1)).toThrow(
      `Input timeout must be a whole number of at least 1, not "${value}".`,
    );
  });
});
