import { describe, expect, it } from 'vitest';
import { TaskQueueDatatype, type Queue } from './datatype';

describe('the queue datatype', () => {
  it('makes an empty queue that says it is not draft content', () => {
    const doc = {} as Queue;
    TaskQueueDatatype.init(doc, undefined as never);
    expect(doc).toEqual({ jobs: {}, '@patchwork': { draftContent: false } });
  });
});
