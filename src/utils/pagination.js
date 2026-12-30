const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

// `?cursor=a&cursor=b` arrives as an array, which Prisma rejects with a 500.
// The caller sent a bad request, so tell them (422) instead.
function parsePagination(query) {
    const asked = parseInt(query.limit, 10) || DEFAULT_LIMIT;
    const limit = Math.max(1, Math.min(asked, MAX_LIMIT));
    const cursor = query.cursor;
    if (cursor !== undefined && typeof cursor !== 'string') {
        return { error: 'cursor must be a single value' };
    }
    return { limit, cursor };
}

function paginationError(res, message) {
    return res.status(422).json({ error: { code: 'VALIDATION_FAILED', message } });
}

function buildPageResponse(items, limit) {
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    return {
        data: page,
        meta: {
            nextCursor: hasMore ? page[page.length - 1].id : null,
            hasMore,
        },
    };
}

module.exports = { parsePagination, paginationError, buildPageResponse };
