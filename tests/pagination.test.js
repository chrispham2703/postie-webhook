const { parsePagination } = require('../src/utils/pagination');

describe('parsePagination limit', () => {
    test.each([
        ['-5', 1],
        ['-1', 1],
        ['1', 1],
        ['50', 50],
        ['1000', 100],
        ['0', 20],
        ['abc', 20],
        [undefined, 20],
    ])('?limit=%s gives %i', (limit, expected) => {
        expect(parsePagination({ limit })).toEqual({ limit: expected, cursor: undefined });
    });
});
