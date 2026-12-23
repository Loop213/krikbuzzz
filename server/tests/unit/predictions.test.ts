import { describe, it, expect } from 'vitest';
import {
  calculatePredictionPoints,
  getBucketForRuns,
  isValidBucket,
} from '../../src/services/predictions.js';

describe('prediction scoring unit tests', () => {
  it('validates allowed buckets strictly', () => {
    expect(isValidBucket('0-5')).toBe(true);
    expect(isValidBucket('6-10')).toBe(true);
    expect(isValidBucket('11+')).toBe(true);
    expect(isValidBucket('0-6')).toBe(false);
    expect(isValidBucket('12+')).toBe(false);
    expect(isValidBucket('')).toBe(false);
    expect(isValidBucket(null)).toBe(false);
  });

  it('maps runs to correct buckets including boundary values', () => {
    expect(getBucketForRuns(0)).toBe('0-5');
    expect(getBucketForRuns(5)).toBe('0-5');
    expect(getBucketForRuns(6)).toBe('6-10');
    expect(getBucketForRuns(8)).toBe('6-10');
    expect(getBucketForRuns(10)).toBe('6-10');
    expect(getBucketForRuns(11)).toBe('11+');
    expect(getBucketForRuns(24)).toBe('11+');
  });

  it('awards 10 exact, 3 adjacent, 0 otherwise', () => {
    // Example from spec: actual 8 runs -> 6-10 gets 10, 0-5 and 11+ get 3
    expect(calculatePredictionPoints('6-10', 8)).toBe(10);
    expect(calculatePredictionPoints('0-5', 8)).toBe(3);
    expect(calculatePredictionPoints('11+', 8)).toBe(3);

    // Actual 3 runs (bucket 0-5)
    expect(calculatePredictionPoints('0-5', 3)).toBe(10);
    expect(calculatePredictionPoints('6-10', 3)).toBe(3);
    expect(calculatePredictionPoints('11+', 3)).toBe(0);

    // Actual 14 runs (bucket 11+)
    expect(calculatePredictionPoints('11+', 14)).toBe(10);
    expect(calculatePredictionPoints('6-10', 14)).toBe(3);
    expect(calculatePredictionPoints('0-5', 14)).toBe(0);
  });
});
