const { body } = require('express-validator');
const { checkEndpointUrl } = require('../utils/safeUrl');

// bail() stops an array or number reaching the URL check (and a DNS lookup).
const urlRule = (chain) => chain
    .isString().withMessage('url must be an http or https URL').bail()
    .trim()
    .custom((value) => checkEndpointUrl(value));

// Shared by /api/endpoints and /api/dashboard/endpoints so a validation fix
// only has to be made once.
const createEndpointRules = [
    body('appId').isString().trim().notEmpty().withMessage('appId is required'),
    urlRule(body('url')),
    body('description').optional().isString(),
    body('filterTypes').optional().isArray().withMessage('filterTypes must be an array of strings'),
    body('filterTypes.*').optional().isString(),
];

const updateEndpointRules = [
    urlRule(body('url').optional()),
    body('description').optional().isString(),
    body('filterTypes').optional().isArray().withMessage('filterTypes must be an array of strings'),
    body('filterTypes.*').optional().isString(),
    // isBoolean() accepts "true", "1" and arrays, which then reach Prisma unconverted.
    body('disabled').optional().custom((v) => typeof v === 'boolean').withMessage('disabled must be a boolean'),
];

module.exports = { createEndpointRules, updateEndpointRules };
