// How numbers are printed, and what the functions make of results that aren't numbers.

import { describe, expect, test } from 'vitest';
import { builtins } from '../src/lang/builtins';
import { ASError, printNumber, printApprox, printPercent, printShort } from '../src/lang/values';
import { PLACES, numberAt, placeOf } from '../src/ui/places';

describe('printing numbers', () => {
  test('whole numbers in full, others to four significant figures', () => {
    expect(printNumber(1234567)).toBe('1,234,567');
    expect(printNumber(3.14159)).toBe('3.142');
    expect(printNumber(0.000123456)).toBe('0.0001235');
    expect(printNumber(-47.512)).toBe('-47.51');
  });

  test('but never rounded to less than a whole number', () => {
    expect(printNumber(123456.7)).toBe('123,457');
    expect(printNumber(999995.6)).toBe('999,996');
    expect(printNumber(-12345.67)).toBe('-12,346');
    expect(printNumber(1234.5)).toBe('1,235');
  });

  test('numbers too large or too small to write out get an exponent', () => {
    expect(printNumber(Math.exp(100))).toBe('2.688 × 10^43');
    expect(printNumber(-1.5e-12)).toBe('-1.5 × 10^-12');
    expect(printNumber(999_999_999_999_999)).toBe('999,999,999,999,999');
    expect(printNumber(0.0000012345)).toBe('0.000001235');
    expect(printNumber(0)).toBe('0');
  });

  test('percentages: what turned up is not 0.0%, and what did not always is not 100.0%', () => {
    expect(printPercent(25, 100)).toBe('25.0%');
    expect(printPercent(0, 100_000)).toBe('0%');
    expect(printPercent(12, 100_000)).toBe('<0.1%');
    expect(printPercent(99_988, 100_000)).toBe('>99.9%');
    expect(printPercent(100_000, 100_000)).toBe('100%');
    expect(printPercent(0, 0)).toBe('0%');
  });
});

describe('results that are not finite numbers are errors', () => {
  const short = (value: unknown) => (value instanceof ASError ? value.shortMsg : value);

  test('from functions', () => {
    expect(short(builtins.sqrt([-1]))).toBe('#NUM!');
    expect(short(builtins.ln([0]))).toBe('#NUM!');
    expect(short(builtins.exp([1000]))).toBe('#NUM!');
    expect(short(builtins.mod([5, 0]))).toBe('#NUM!');
    expect(builtins.sqrt([9])).toBe(3);
  });

  test('and from arithmetic', () => {
    expect(short(builtins['*']([1e200, 1e200]))).toBe('#NUM!');
    expect(short(builtins['/']([1, 0]))).toBe('#DIV/0!');
    expect(builtins['+']([1, 2])).toBe(3);
  });
});

describe("a range slider's places", () => {
  test('the ends are the smallest and the largest number, exactly', () => {
    const [min, max] = [0.1, 0.7];
    expect(numberAt(0, min, max)).toBe(min);
    expect(numberAt(PLACES, min, max)).toBe(max);
    expect(placeOf(min, min, max)).toBe(0);
    expect(placeOf(max, min, max)).toBe(PLACES);
  });

  test('a number is at the place nearest to it, and numbers beyond the ends are at the ends', () => {
    expect(placeOf(15, 10, 20)).toBe(PLACES / 2);
    expect(numberAt(PLACES / 2, 10, 20)).toBe(15);
    expect(placeOf(-5, 10, 20)).toBe(0);
    expect(placeOf(99, 10, 20)).toBe(PLACES);
  });

  test('whole numbers: the thumbs stop at whole numbers', () => {
    expect(numberAt(37, 15, 57)).toBeCloseTo(22.77, 10);
    expect(numberAt(37, 15, 57, true)).toBe(23);
    for (let place = 0; place <= PLACES; place++) expect(Number.isInteger(numberAt(place, 2, 12, true))).toBe(true);
  });
});

describe('short counts, for where room is short', () => {
  test('in full below 10,000, then two or so figures', () => {
    expect([40, 7_998, 12_345, 100_000, 2_598_960, 60_466_176, 3.2e9].map(printShort)).toEqual([
      '40', '7,998', '12k', '100k', '2.6M', '60M', '3.2B',
    ]);
  });
});

describe('estimates, to as many figures as they are worth', () => {
  test('two figures, or three from 100 up', () => {
    expect([5.514, 1.947, 0.01234, 88.57, 13_738, 850, -2.718, 0].map(printApprox)).toEqual([
      '5.5', '1.9', '0.012', '89', '13,700', '850', '-2.7', '0',
    ]);
  });
});
