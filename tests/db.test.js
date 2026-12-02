const fs = require('fs');
const path = require('path');

// docs/GRACEFUL_SHUTDOWN.md: one PrismaClient per process. Every extra
// `new PrismaClient()` is another connection pool against Postgres's limit.
function jsFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
        const full = path.join(dir, item.name);
        if (item.isDirectory()) return jsFiles(full);
        return path.extname(full) === '.js' ? [full] : [];
    });
}

test('only src/db.js creates a PrismaClient', () => {
    const srcDir = path.join(__dirname, '..', 'src');
    const offenders = jsFiles(srcDir)
        .filter((file) => file !== path.join(srcDir, 'db.js'))
        .filter((file) => /new PrismaClient\s*\(/.test(fs.readFileSync(file, 'utf8')))
        .map((file) => path.relative(srcDir, file));

    expect(offenders).toEqual([]);
});
